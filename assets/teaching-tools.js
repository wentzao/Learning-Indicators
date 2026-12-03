import { getStroke } from './vendor/perfect-freehand-1.2.3.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const STORAGE_KEY = 'wentzao-teaching-marks-v1';
const SHAPES = new Set(['line', 'arrow', 'rect', 'ellipse']);
const INK_TOOLS = new Set(['pen', 'marker', ...SHAPES]);
const TEXT_TOOLS = new Set(['note', 'text']);
const MAX_POINTS = 3000;
const MAX_TEXT = 1500;
const MIN_NOTE_WIDTH = 144;
const MIN_NOTE_HEIGHT = 102;

function svgNode(tag, attributes = {}) {
  const element = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  return element;
}

function shapePath(kind, x, y, width) {
  if (kind === 'rect') return `M0 0H${x}V${y}H0Z`;
  if (kind === 'ellipse') {
    const rx = Math.abs(x / 2);
    const ry = Math.abs(y / 2);
    if (!rx || !ry) return `M0 0L${x} ${y}`;
    return `M0 ${y / 2}a${rx} ${ry} 0 1 0 ${x} 0a${rx} ${ry} 0 1 0 ${-x} 0Z`;
  }
  const line = `M0 0L${x} ${y}`;
  if (kind !== 'arrow') return line;
  const length = Math.min(Math.hypot(x, y) / 2, 12 + width);
  const angle = Math.atan2(y, x);
  const wing = shift => `${x - length * Math.cos(angle + shift)} ${y - length * Math.sin(angle + shift)}`;
  return `${line}M${wing(.53)}L${x} ${y}L${wing(-.53)}`;
}

function outlinePath(points) {
  if (!points.length) return '';
  const midpoint = (point, next) => `${((point[0] + next[0]) / 2).toFixed(2)} ${((point[1] + next[1]) / 2).toFixed(2)}`;
  const start = midpoint(points.at(-1), points[0]);
  const segments = points.map((point, i) => `Q${point[0].toFixed(2)} ${point[1].toFixed(2)} ${midpoint(point, points[(i + 1) % points.length])}`);
  return `M${start}${segments.join('')}Z`;
}

function validDocument(value) {
  if (value?.version !== 1 || !value.views || typeof value.views !== 'object') return false;
  const validNumber = number => Number.isFinite(number) && Math.abs(number) <= 100000;
  return Object.entries(value.views).every(([view, marks]) => (
    /^(desktop|mobile):(all|[2-5]-[3-6]歲)(:focus:[身認語社情美]-\d+-\d+)?$/.test(view) && Array.isArray(marks) && marks.every(mark => (
      typeof mark?.id === 'string' && mark.id.length <= 80
      && typeof mark.anchor === 'string' && mark.anchor.length <= 100
      && validNumber(mark.x) && validNumber(mark.y)
      && (TEXT_TOOLS.has(mark.kind)
        ? typeof mark.text === 'string' && mark.text.length <= MAX_TEXT
          && (mark.width === undefined || validNumber(mark.width) && mark.width > 0)
          && (mark.height === undefined || validNumber(mark.height) && mark.height > 0)
        : INK_TOOLS.has(mark.kind) && /^#[\da-f]{6}$/i.test(mark.color)
          && validNumber(mark.width) && mark.width > 0 && mark.width <= 40
          && Array.isArray(mark.points) && mark.points.length > 0 && mark.points.length <= MAX_POINTS
          && mark.points.every(point => Array.isArray(point) && point.length === 3 && point.every(validNumber)
            && point[2] >= 0 && point[2] <= 1))
    ))
  ));
}

export function initTeachingTools(app, showToast) {
  const byId = id => document.getElementById(id);
  const toolbar = byId('teachingToolbar');
  const moreButton = byId('moreTools');
  const more = byId('teachingMore');
  const settings = byId('toolOptions');
  const inkControls = byId('inkControls');
  const historyControls = byId('historyControls');
  const undo = byId('undoMarks');
  const redo = byId('redoMarks');
  const deleteMark = byId('deleteMark');
  const colorInput = byId('inkColor');
  const sizes = byId('strokeSizes');
  const fingerDrawing = byId('fingerDrawing');
  const clearDialog = byId('clearMarksModal');
  const clearButton = byId('clearMarks');
  const eraseButton = toolbar.querySelector('[data-tool="erase"]');
  const toolButtons = [...toolbar.querySelectorAll('[data-tool]')];
  const ink = svgNode('svg', { class: 'annotation-ink', 'aria-hidden': 'true' });
  const page = document.body;
  const sidebar = document.querySelector('.sidebar');
  const trails = svgNode('svg', { class: 'laser-trails', 'aria-hidden': 'true' });
  const notes = document.createElement('div');
  const laser = document.createElement('div');
  notes.className = 'annotation-notes';
  laser.className = 'teaching-laser';
  laser.hidden = true;
  laser.setAttribute('aria-hidden', 'true');
  document.body.append(laser);

  let views = {};
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (validDocument(saved)) views = saved.views;
    fingerDrawing.checked = localStorage.getItem(STORAGE_KEY + '-finger') === 'true';
  } catch { /* Browser storage can be unavailable. */ }
  const colors = { pen: '#cc3535', marker: '#ffd545', shape: '#245c45' };
  const widths = { pen: [2, 4, 7], marker: [10, 18, 28], shape: [2, 4, 7] };
  const size = { pen: 1, marker: 1, shape: 1 };
  const history = new Map();
  const rendered = new Map();
  const resize = new ResizeObserver(entries => {
    if (entries.some(entry => entry.target === toolbar)) {
      const rect = toolbar.getBoundingClientRect();
      document.body.style.setProperty('--teaching-bottom-space', `${Math.ceil(window.innerHeight - rect.top + 26)}px`);
    }
    refresh();
  });
  let baseView;
  let view;
  let marks = [];
  let anchors = new Map();
  let tool = 'browse';
  let selected = null;
  let gesture = null;
  let fingerPan = null;
  let frame;
  let laserTimer;
  let saveTimer;
  let nextId = 0;

  function announce(message) {
    byId('teachingStatus').textContent = message;
  }

  function persist() {
    clearTimeout(saveTimer);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, views }));
    } catch {
      showToast('無法儲存標記，請使用匯出保留。');
    }
  }

  function queueSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (gesture) queueSave();
      else persist();
    }, 450);
  }

  function timeline(key = view) {
    if (!history.has(key)) history.set(key, { undo: [], redo: [] });
    return history.get(key);
  }

  function snapshot() {
    return JSON.stringify(marks);
  }

  function record(before, after = snapshot(), key = view) {
    if (before === after) return;
    remember(before, key);
  }

  function remember(entry, key = view) {
    const stack = timeline(key);
    stack.undo.push(entry);
    if (stack.undo.length > 25) stack.undo.shift();
    stack.redo.length = 0;
    queueSave();
    updateActions();
  }

  function updateActions() {
    const stack = timeline();
    undo.disabled = !stack.undo.length;
    redo.disabled = !stack.redo.length;
    clearButton.disabled = !marks.length;
    updateToolOptions();
  }

  function updateToolOptions() {
    const hasInkOptions = INK_TOOLS.has(tool);
    inkControls.hidden = !hasInkOptions;
    historyControls.hidden = !hasInkOptions && undo.disabled && redo.disabled;
    deleteMark.hidden = tool !== 'select' || !selected;
    clearButton.hidden = tool !== 'erase';
    settings.hidden = !more.hidden || (inkControls.hidden && historyControls.hidden && deleteMark.hidden && clearButton.hidden);
  }

  function changeHistory(direction) {
    finishGesture();
    const stack = timeline();
    const previous = stack[direction].pop();
    if (previous === undefined) return;
    const opposite = stack[direction === 'undo' ? 'redo' : 'undo'];
    if (typeof previous === 'string') {
      opposite.push(snapshot());
      views[view] = marks = JSON.parse(previous);
      selected = null;
      renderAll();
    } else if (direction === 'undo') {
      const mark = marks.find(item => item.id === previous.id);
      if (!mark) return;
      opposite.push(mark);
      removeMark(mark);
    } else {
      marks.push(previous);
      renderMark(previous);
      opposite.push({ id: previous.id });
    }
    queueSave();
    updateActions();
    announce(direction === 'undo' ? '已復原' : '已重做');
  }

  function setMore(open) {
    more.hidden = !open;
    updateToolOptions();
    alignToolHighlight();
    moreButton.setAttribute('aria-expanded', String(open));
  }

  const actions = toolbar.querySelector('.teaching-actions');
  const highlight = actions.querySelector('.tool-highlight');
  const sizeHighlight = sizes.querySelector('.tool-highlight');
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let highlightedButton;
  let highlightedSize;

  function bounceHighlight(element) {
    if (reducedMotion.matches) return;
    element.getAnimations().filter(animation => animation.id === 'jelly').forEach(animation => animation.cancel());
    element.animate([{ scale: '1 1' }, { scale: '1.04 .9', offset: .3 }, { scale: '.98 1.05', offset: .55 },
      { scale: '1.01 .99', offset: .8 }, { scale: '1 1' }], { id: 'jelly', duration: 500, easing: 'cubic-bezier(.3,.7,.4,1)' });
  }

  function alignHighlight(element, button, previousButton) {
    element.style.width = button.offsetWidth + 'px';
    element.style.height = button.offsetHeight + 'px';
    element.style.transform = `translate(${button.offsetLeft}px, ${button.offsetTop}px)`;
    if (previousButton && previousButton !== button) bounceHighlight(element);
    return button;
  }

  function alignToolHighlight() {
    const current = toolButtons.find(button => button.dataset.tool === tool);
    const button = !more.hidden || more.contains(current) ? moreButton : current;
    if (button) highlightedButton = alignHighlight(highlight, button, highlightedButton);
  }

  function alignSizeHighlight() {
    const button = sizes.querySelector('[data-size][aria-pressed="true"]');
    if (button?.offsetWidth) highlightedSize = alignHighlight(sizeHighlight, button, highlightedSize);
  }

  new ResizeObserver(alignToolHighlight).observe(actions);
  new ResizeObserver(alignSizeHighlight).observe(sizes);

  const palettes = {
    pen: [['墨綠','#245c45'], ['黑','#212828'], ['紅','#cc3535'], ['藍','#245fc3'], ['紫','#8050b0']],
    marker: [['黃','#ffd545'], ['粉紅','#ff82ae'], ['橘','#ff9c47'], ['綠','#77d98b'], ['藍','#68c8f0']]
  };
  const quickColors = byId('quickColors');
  function updatePalette() {
    const choices = palettes[tool === 'marker' ? 'marker' : 'pen'];
    quickColors.replaceChildren(...choices.map(([name, value]) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.title = name;
      button.setAttribute('aria-label', name + '色');
      button.setAttribute('aria-pressed', String(colorInput.value === value));
      button.style.setProperty('--swatch', value);
      button.dataset.color = value;
      return button;
    }));
  }
  function chooseColor(value) {
    colors[styleKey()] = colorInput.value = value;
    for (const button of quickColors.children) button.setAttribute('aria-pressed', String(button.dataset.color === value));
    colorInput.parentElement.style.setProperty('--custom', value);
    colorInput.parentElement.classList.toggle('custom-selected', !quickColors.querySelector('[aria-pressed="true"]'));
    updateCursor();
  }
  quickColors.addEventListener('click', event => {
    const button = event.target.closest('[data-color]');
    if (button) chooseColor(button.dataset.color);
  });

  function styleKey() {
    return SHAPES.has(tool) ? 'shape' : tool;
  }

  function updateCursor() {
    const color = colors[tool];
    const icons = {
      pen: `<path fill="white" d="M3 28l2-8L21 4q2-2 4 0l3 3q2 2 0 4L12 27z"/><path fill="${color}" d="m5 20 7 7-9 1zM17 8l4-4q2-2 4 0l3 3q2 2 0 4l-4 4z"/><path d="m9 20 11-11"/>`,
      marker: `<path fill="${color}" d="m3 27 2-6 4-3 5 5-5 4z"/><path fill="white" d="m6 18 13-14q2-2 4 0l5 5q2 2 0 4L15 25z"/><path fill="${color}" d="m16 7 3-3q2-2 4 0l5 5q2 2 0 4l-3 3z"/>`,
      erase: '<path fill="white" d="M3 19 18 4q2-2 4 0l6 6q2 2 0 4L15 27H9z"/><path fill="#e9aa9d" d="m3 19 6-6 11 10-5 4H9z"/>',
      laser: '<circle cx="16" cy="16" r="5" fill="#ff433b" stroke="white"/>'
    };
    if (!icons[tool]) {
      page.style.removeProperty('--drawing-cursor');
      return;
    }
    const icon = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><g stroke="#24342c" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round">${icons[tool]}</g></svg>`;
    const hotspot = { pen: '3 28', marker: '3 27', erase: '9 27', laser: '16 16' }[tool];
    page.style.setProperty('--drawing-cursor', `url("data:image/svg+xml,${encodeURIComponent(icon)}") ${hotspot}, crosshair`);
  }

  function setTool(next) {
    fingerPan = null;
    finishGesture();
    tool = next;
    if (tool !== 'select') select(null);
    page.dataset.teachingTool = tool;
    setMore(false);
    updateCursor();
    page.dataset.fingerDrawing = String(fingerDrawing.checked);
    for (const button of toolButtons) button.setAttribute('aria-pressed', String(button.dataset.tool === tool));
    const active = toolButtons.find(button => button.dataset.tool === tool);
    byId('moreLabel').textContent = active && more.contains(active) ? active.textContent : '更多';
    moreButton.setAttribute('aria-label', '更多教學工具' + (active && more.contains(active) ? `，目前為${active.textContent}` : ''));
    if (INK_TOOLS.has(tool)) {
      const key = styleKey();
      colorInput.value = colors[key];
      updatePalette();
      chooseColor(colors[key]);
      for (const button of sizes.querySelectorAll('button')) button.setAttribute('aria-pressed', String(+button.dataset.size === size[key]));
      alignSizeHighlight();
    }
    laser.hidden = true;
  }

  function anchorAt(x, y) {
    for (const element of document.elementsFromPoint(x, y)) {
      if (ink.contains(element) || notes.contains(element)) continue;
      const anchor = element.closest('[data-annotation-anchor]');
      if (anchor && anchor !== page) return anchor;
    }
    return page;
  }

  function anchorFor(mark) {
    return anchors.get(mark.anchor);
  }

  function origin(anchor) {
    return anchor.getBoundingClientRect();
  }

  function visibleAnchorBounds(key) {
    const anchor = anchors.get(key);
    const bounds = anchor?.getBoundingClientRect();
    if (!bounds?.width || !bounds.height) return null;
    if (anchor.classList.contains('table-scroll') && anchor.closest('.goal-overview:not([open])')) return null;
    return bounds;
  }

  function place(mark, element, bounds = visibleAnchorBounds(mark.anchor),
    layerRect = origin(TEXT_TOOLS.has(mark.kind) ? notes : ink)) {
    if (!bounds) {
      element.style.display = 'none';
      return;
    }
    element.style.display = '';
    const x = bounds.left - layerRect.left + mark.x;
    const y = bounds.top - layerRect.top + mark.y;
    if (TEXT_TOOLS.has(mark.kind)) {
      if (mark.kind === 'note') {
        element.style.width = mark.width ? mark.width + 'px' : '';
        element.style.height = mark.height ? mark.height + 'px' : '';
      }
      const noteX = Math.max(0, Math.min(x, layerRect.width - element.offsetWidth));
      const noteY = Math.max(0, Math.min(y, layerRect.height - element.offsetHeight));
      element.style.transform = `translate(${noteX}px, ${noteY}px)`;
    } else {
      element.setAttribute('transform', `translate(${x} ${y})`);
    }
  }

  function refresh() {
    if (!marks.length || frame !== undefined) return;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      // Marks on the same content share its position. Read it once per frame.
      const anchorRects = new Map();
      for (const { anchor } of marks) {
        if (!anchorRects.has(anchor)) anchorRects.set(anchor, visibleAnchorBounds(anchor));
      }
      const inkRect = origin(ink);
      const notesRect = origin(notes);
      for (const mark of marks) {
        const item = rendered.get(mark.id);
        const layerRect = TEXT_TOOLS.has(mark.kind) ? notesRect : inkRect;
        if (item) place(mark, item.element, anchorRects.get(mark.anchor), layerRect);
      }
    });
  }

  function setInkPath(mark, item, complete) {
    const { kind, width, points } = mark;
    let path;
    if (kind === 'pen') {
      path = outlinePath(getStroke(points, {
        size: width * 2, thinning: .62, smoothing: .68, streamline: .36,
        simulatePressure: !mark.pressure, last: complete
      }));
    } else if (SHAPES.has(kind)) {
      const [x, y] = points.at(-1);
      path = shapePath(kind, x, y, width);
    } else {
      const coordinates = points.length === 1 ? [...points, [.01, .01]] : points;
      path = coordinates.map(([x, y], index) => `${index === 0 ? 'M' : 'L'}${x} ${y}`).join('');
    }
    item.path.setAttribute('d', path);
    if (complete) item.hit.setAttribute('d', path);
  }

  function renderMark(mark) {
    let item;
    if (TEXT_TOOLS.has(mark.kind)) {
      const element = document.createElement('div');
      const header = document.createElement('div');
      const move = document.createElement('button');
      const remove = document.createElement('button');
      const field = document.createElement('textarea');
      const label = mark.kind === 'note' ? '便利貼' : '文字';
      element.className = mark.kind === 'text' ? 'annotation-note annotation-text' : 'annotation-note';
      header.className = 'annotation-note-header';
      move.type = remove.type = 'button';
      move.className = 'note-handle';
      move.title = '拖曳移動，或用方向鍵微調';
      move.setAttribute('aria-label', `移動${label}`);
      remove.type = 'button';
      remove.className = 'note-remove';
      remove.title = `刪除${label}`;
      remove.setAttribute('aria-label', remove.title);
      remove.textContent = '×';
      field.setAttribute('aria-label', label);
      field.placeholder = mark.kind === 'note' ? '寫下討論重點…' : '輸入文字…';
      field.value = mark.text;
      field.maxLength = MAX_TEXT;
      field.rows = mark.kind === 'note' ? 3 : 2;
      let beforeEdit;
      field.addEventListener('focus', () => { beforeEdit = snapshot(); });
      field.addEventListener('input', () => {
        mark.text = field.value;
        queueSave();
      });
      field.addEventListener('blur', () => {
        if (beforeEdit !== undefined && marks.includes(mark)) record(beforeEdit);
        beforeEdit = undefined;
      });
      remove.addEventListener('click', () => {
        const before = snapshot();
        removeMark(mark);
        record(before);
      });
      move.addEventListener('keydown', event => {
        const offsets = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
        const offset = offsets[event.key];
        if (!offset) return;
        event.preventDefault();
        const before = snapshot();
        const step = event.shiftKey ? 12 : 2;
        mark.x += offset[0] * step;
        mark.y += offset[1] * step;
        place(mark, element);
        record(before);
      });
      header.append(move, remove);
      element.append(header, field);
      if (mark.kind === 'note') {
        for (const edge of ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw']) {
          const handle = document.createElement('span');
          handle.className = 'note-resize';
          handle.dataset.noteResize = edge;
          handle.setAttribute('aria-hidden', 'true');
          element.append(handle);
        }
      }
      notes.append(element);
      item = { element, field };
    } else {
      const element = svgNode('g', { class: 'annotation-stroke' });
      const pen = mark.kind === 'pen';
      const hit = svgNode('path', {
        class: 'annotation-hit', fill: pen || mark.kind === 'rect' || mark.kind === 'ellipse' ? 'transparent' : 'none',
        stroke: 'transparent', 'stroke-width': mark.width + 16, 'stroke-linecap': 'round', 'stroke-linejoin': 'round'
      });
      const path = svgNode('path', {
        fill: pen ? mark.color : 'none', stroke: pen ? 'none' : mark.color,
        'stroke-width': mark.width, 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
        opacity: mark.kind === 'marker' ? .37 : 1
      });
      element.append(hit, path);
      ink.append(element);
      item = { element, path, hit };
      setInkPath(mark, item, true);
    }
    item.element.dataset.markId = mark.id;
    rendered.set(mark.id, item);
    place(mark, item.element);
    return item;
  }

  function renderAll() {
    rendered.clear();
    ink.replaceChildren();
    notes.replaceChildren();
    for (const mark of marks) renderMark(mark);
  }

  function select(mark) {
    rendered.get(selected?.id)?.element.classList.remove('mark-selected');
    selected = mark;
    rendered.get(mark?.id)?.element.classList.add('mark-selected');
    updateActions();
  }

  function removeMark(mark) {
    if (selected === mark) select(null);
    const index = marks.indexOf(mark);
    if (index !== -1) marks.splice(index, 1);
    rendered.get(mark.id)?.element.remove();
    rendered.delete(mark.id);
  }

  function markAt(x, y) {
    const picked = document.elementsFromPoint(x, y).find(element => element.closest('[data-mark-id]'));
    const id = picked?.closest('[data-mark-id]').dataset.markId;
    return marks.find(mark => mark.id === id);
  }

  function appendLaserPoint(path, event) {
    const bounds = origin(trails);
    const samples = event.getCoalescedEvents?.();
    for (const sample of samples?.length ? samples : [event]) {
      const point = trails.createSVGPoint();
      point.x = sample.clientX - bounds.left;
      point.y = sample.clientY - bounds.top;
      path.points.appendItem(point);
    }
  }

  function showLaser(x, y) {
    laser.style.transform = `translate(${x}px, ${y}px)`;
    laser.hidden = false;
    clearTimeout(laserTimer);
    laserTimer = setTimeout(() => { laser.hidden = true; }, 270);
  }

  function makeMark(kind, anchor, x, y) {
    const rect = origin(anchor);
    return {
      id: globalThis.crypto?.randomUUID?.() || `${Date.now()}-${nextId++}`,
      kind, anchor: anchor.dataset.annotationAnchor, x: x - rect.left, y: y - rect.top
    };
  }

  function begin(event) {
    if (!event.isPrimary || event.button !== 0 || !view) return;
    if (fingerPan && (event.pointerType === 'touch' || event.pointerType === 'pen')) return;
    const { clientX: x, clientY: y } = event;
    const noteHandle = event.target.closest('.note-handle');
    const resizeEdge = event.target.closest('[data-note-resize]')?.dataset.noteResize;
    const onNoteControl = noteHandle || resizeEdge;
    const isInkSurface = event.target === ink || ink.contains(event.target);
    if (tool === 'browse' && !onNoteControl) return;
    if (!isInkSurface && event.target !== notes && !event.target.closest('.annotation-note')) return;
    if (event.pointerType === 'touch' && !fingerDrawing.checked && !onNoteControl && tool !== 'note' && tool !== 'select') return;
    if (gesture) {
      // Once Safari identifies the native stylus contact it owns the stroke.
      // Pointer batches may arrive late, restart, or contain older positions.
      if (gesture.nativeId !== undefined && event.pointerType === 'pen' && !event.touchOnly) return;
      // A new primary contact starts a stroke even if the last lift was lost.
      // A resting finger must never terminate a live pencil stroke.
      if (gesture.pointerType !== event.pointerType && event.pointerType !== 'pen') return;
      finishGesture();
    }
    const anchor = anchorAt(x, y);
    const mark = onNoteControl || tool === 'select' || tool === 'erase' ? markAt(x, y) : null;
    if (!onNoteControl && (tool === 'select' || tool === 'browse')) {
      if (event.target.closest('textarea, .note-remove')) return;
      select(mark || null);
      if (!mark) return;
    }
    if (document.activeElement?.closest('.annotation-note')) document.activeElement.blur();
    const before = !onNoteControl && (INK_TOOLS.has(tool) || tool === 'laser') ? null : snapshot();
    const state = { id: event.pointerId, pointerType: event.pointerType, before, x, y, kind: tool, mark: null };
    if (resizeEdge && mark) {
      const layer = origin(notes);
      const rect = origin(rendered.get(mark.id).element);
      state.kind = 'resize';
      state.mark = mark;
      state.initial = { x: mark.x, y: mark.y, width: mark.width, height: mark.height };
      state.resize = {
        edge: resizeEdge, layerLeft: layer.left, layerTop: layer.top,
        left: rect.left - layer.left, right: rect.right - layer.left,
        top: rect.top - layer.top, bottom: rect.bottom - layer.top
      };
    } else if (noteHandle || tool === 'select') {
      if (!mark) return;
      state.kind = 'move';
      state.mark = mark;
      state.initial = { x: mark.x, y: mark.y };
      if (TEXT_TOOLS.has(mark.kind)) rendered.get(mark.id).element.classList.add('is-dragging');
    } else if (tool === 'erase') {
      if (mark) removeMark(mark);
    } else if (tool === 'laser') {
      const path = svgNode('polyline');
      trails.append(path);
      state.trail = path;
      appendLaserPoint(path, event);
      showLaser(x, y);
    } else if (tool === 'note') {
      state.anchor = anchor;
    } else if (INK_TOOLS.has(tool)) {
      const created = makeMark(tool, anchor, x, y);
      if (tool === 'pen') created.pressure = event.pointerType === 'pen';
      created.color = colors[styleKey()];
      created.width = widths[styleKey()][size[styleKey()]];
      created.points = [[0, 0, event.pressure || .5]];
      marks.push(created);
      state.mark = created;
      renderMark(created);
    } else {
      return;
    }
    gesture = state;
    if (event.pointerType !== 'touch' || onNoteControl || fingerDrawing.checked) event.preventDefault();
    // Touch and Pencil already have implicit capture on the drawing surface.
    if (event.pointerType === 'mouse') {
      try { page.setPointerCapture(event.pointerId); } catch { /* Pointer already ended. */ }
    }
  }

  function resizeNote(state, x, y) {
    const { mark, resize: start } = state;
    const layer = origin(notes);
    const dx = x - state.x + start.layerLeft - layer.left;
    const dy = y - state.y + start.layerTop - layer.top;
    const minWidth = Math.min(MIN_NOTE_WIDTH, layer.width);
    const edge = start.edge;
    let { left, right, top, bottom } = start;
    if (edge.includes('w')) left = Math.max(0, Math.min(left + dx, right - minWidth));
    if (edge.includes('e')) right = Math.min(layer.width, Math.max(right + dx, left + minWidth));
    if (edge.includes('n')) top = Math.max(0, Math.min(top + dy, bottom - MIN_NOTE_HEIGHT));
    if (edge.includes('s')) bottom = Math.min(layer.height, Math.max(bottom + dy, top + MIN_NOTE_HEIGHT));
    const anchor = origin(anchorFor(mark));
    const width = right - left;
    const height = bottom - top;
    const widthChanged = Math.abs(width - (start.right - start.left)) >= .5;
    const heightChanged = Math.abs(height - (start.bottom - start.top)) >= .5;
    Object.assign(mark, {
      x: widthChanged ? left + layer.left - anchor.left : state.initial.x,
      y: heightChanged ? top + layer.top - anchor.top : state.initial.y,
      width: widthChanged ? width : state.initial.width,
      height: heightChanged ? height : state.initial.height
    });
    refresh();
  }

  function move(event) {
    const x = event.clientX;
    const y = event.clientY;
    if (tool === 'laser' && !gesture && event.pointerType !== 'touch' && (event.target === notes || ink.contains(event.target))) showLaser(x, y);
    if (!gesture || gesture.id !== event.pointerId) return;
    const { kind, mark } = gesture;
    if (kind === 'laser') {
      appendLaserPoint(gesture.trail, event);
      showLaser(x, y);
    } else if (kind === 'erase') {
      const dx = x - gesture.x;
      const dy = y - gesture.y;
      const steps = Math.min(20, Math.max(1, Math.ceil(Math.hypot(dx, dy) / 6)));
      for (let i = 1; i <= steps; i++) {
        const hit = markAt(gesture.x + dx * i / steps, gesture.y + dy * i / steps);
        if (hit) removeMark(hit);
      }
      gesture.x = x;
      gesture.y = y;
    } else if (kind === 'resize') {
      resizeNote(gesture, x, y);
    } else if (kind === 'move') {
      mark.x = gesture.initial.x + x - gesture.x;
      mark.y = gesture.initial.y + y - gesture.y;
      refresh();
    } else if (INK_TOOLS.has(kind)) {
      const samples = event.getCoalescedEvents?.();
      const bounds = origin(anchorFor(mark));
      for (const sample of samples?.length ? samples : [event]) {
        const x = Math.round((sample.clientX - bounds.left - mark.x) * 4) / 4;
        const y = Math.round((sample.clientY - bounds.top - mark.y) * 4) / 4;
        const pressure = Math.round((sample.pressure || .5) * 100) / 100;
        const point = [x, y, pressure];
        if (SHAPES.has(kind)) {
          mark.points[1] = point;
        } else {
          const previous = mark.points.at(-1);
          if (Math.hypot(x - previous[0], y - previous[1]) < .65) continue;
          if (mark.pressure) point[2] = Math.round((previous[2] * .55 + pressure * .45) * 100) / 100;
          if (mark.points.length >= MAX_POINTS) {
            // Keep the whole gesture drawable even during an unusually long stroke.
            mark.points = mark.points.filter((_, i) => i % 2 === 0 || i === MAX_POINTS - 1);
          }
          mark.points.push(point);
        }
      }
      if (gesture.inkFrame === undefined) {
        const current = gesture;
        current.inkFrame = requestAnimationFrame(() => {
          current.inkFrame = undefined;
          if (gesture === current) setInkPath(mark, rendered.get(mark.id), false);
        });
      }
    }
  }

  function finishGesture(event) {
    const state = gesture;
    if (!state || (event && event.pointerId !== state.id)) return;
    gesture = null;
    if (state.pointerType === 'mouse' && page.hasPointerCapture(state.id)) page.releasePointerCapture(state.id);
    if (state.inkFrame !== undefined) cancelAnimationFrame(state.inkFrame);
    const { kind, mark, before } = state;
    if (kind === 'move') rendered.get(mark.id)?.element.classList.remove('is-dragging');
    if (kind === 'laser') {
      if (event?.type === 'pointerup') appendLaserPoint(state.trail, event);
      const fade = state.trail.animate([{ opacity: 1 }, { opacity: 0 }], { delay: 150, duration: 1100, fill: 'forwards' });
      fade.onfinish = () => state.trail.remove();
      return;
    }
    if (INK_TOOLS.has(kind)) {
      const cancelled = event?.type === 'pointercancel';
      if (SHAPES.has(kind) ? cancelled || !mark.points[1] : cancelled && mark.points.length === 1) {
        removeMark(mark);
      } else {
        setInkPath(mark, rendered.get(mark.id), true);
        remember({ id: mark.id });
      }
      return;
    }
    if (event?.type === 'pointercancel') {
      if (kind === 'move' || kind === 'resize') Object.assign(mark, state.initial);
    } else if (kind === 'move' && event && (mark.x !== state.initial.x || mark.y !== state.initial.y)) {
      const oldOrigin = origin(anchorFor(mark));
      const anchor = anchorAt(event.clientX, event.clientY);
      const newOrigin = origin(anchor);
      mark.anchor = anchor.dataset.annotationAnchor;
      mark.x += oldOrigin.left - newOrigin.left;
      mark.y += oldOrigin.top - newOrigin.top;
    } else if (kind === 'note' && event && Math.hypot(event.clientX - state.x, event.clientY - state.y) < 12) {
      const anchor = state.anchor.isConnected ? state.anchor : app;
      const created = makeMark('note', anchor, state.x, state.y);
      created.text = '';
      marks.push(created);
      const { field } = renderMark(created);
      record(before);
      setTool('browse');
      field.focus();
      return;
    }
    record(before);
    refresh();
  }

  function mount() {
    app.dataset.annotationAnchor = 'app';
    page.dataset.annotationAnchor = 'page';
    sidebar.dataset.annotationAnchor = 'sidebar';
    page.append(ink, notes, trails);
    resize.observe(app);
    resize.observe(toolbar);
  }

  function setFocus(goalId) {
    setView(baseView, goalId);
  }

  function setView(next, goalId) {
    fingerPan = null;
    finishGesture();
    if (notes.contains(document.activeElement)) document.activeElement.blur();
    baseView = next;
    const nextView = goalId ? next + ':focus:' + goalId : next;
    if (clearDialog.open && view !== nextView) clearDialog.close();
    view = nextView;
    clearButton.textContent = goalId ? '清除此聚焦的標記' : '清除此檢視';
    selected = null;
    views[view] ||= [];
    marks = views[view];
    anchors = new Map([['app', app], ['sidebar', sidebar], ['page', page]]);
    for (const anchor of app.querySelectorAll('[data-annotation-anchor]')) {
      if (anchor.closest('.desktop-indicators') && view.startsWith('mobile:')) continue;
      if (anchor.closest('.mobile-indicators') && view.startsWith('desktop:')) continue;
      anchors.set(anchor.dataset.annotationAnchor, anchor);
    }
    renderAll();
    updateActions();
    refresh();
  }

  page.addEventListener('pointerdown', begin);
  page.addEventListener('pointermove', move);
  window.addEventListener('pointerup', finishGesture, true);
  window.addEventListener('pointercancel', finishGesture, true);
  page.addEventListener('lostpointercapture', event => {
    if (event.target === page && gesture?.pointerType === 'mouse' && !page.hasPointerCapture(event.pointerId)) finishGesture(event);
  });
  document.addEventListener('scroll', refresh, true);

  // Changing from drawing to panning cancels the in-progress finger action.
  // Keep it out of undo history, including any marks hit by the eraser.
  function cancelFingerAction() {
    const state = gesture;
    if (state?.pointerType !== 'touch') return;
    gesture = null;
    if (state.inkFrame !== undefined) cancelAnimationFrame(state.inkFrame);
    if (INK_TOOLS.has(state.kind)) {
      removeMark(state.mark);
    } else if (state.kind === 'erase') {
      views[view] = marks = JSON.parse(state.before);
      selected = null;
      renderAll();
      updateActions();
    } else if (state.kind === 'move' || state.kind === 'resize') {
      rendered.get(state.mark.id)?.element.classList.remove('is-dragging');
      Object.assign(state.mark, state.initial);
      refresh();
    } else if (state.kind === 'laser') {
      state.trail.remove();
      laser.hidden = true;
    }
  }

  function panWithFingers(event) {
    if (!event.touches || !fingerDrawing.checked || tool === 'browse') return;
    const fingers = Array.from(event.touches).filter(touch => touch.touchType !== 'stylus');
    if (!fingerPan) {
      if (event.type !== 'touchstart' || fingers.length < 2 || gesture?.pointerType === 'pen') return;
      if (!fingers.every(touch => ink.contains(touch.target) || notes.contains(touch.target))) return;
      fingerPan = { count: 0, y: 0, scroll: 0 };
      cancelFingerAction();
    }
    if (event.cancelable) event.preventDefault();
    if (fingers.length === 0) {
      fingerPan = null;
      return;
    }
    const y = fingers.reduce((sum, touch) => sum + touch.clientY, 0) / fingers.length;
    if (event.type !== 'touchmove' || fingers.length !== fingerPan.count) {
      // Re-anchor when a finger joins or lifts, without jumping or resuming ink.
      fingerPan.count = fingers.length;
      fingerPan.y = y;
      fingerPan.scroll = window.scrollY;
    } else if (fingers.length >= 2) {
      window.scrollTo(window.scrollX, fingerPan.scroll + fingerPan.y - y);
    }
  }

  // Use Safari's stylus touches as a second delivery path for handwriting.
  // Match the two event streams to one mark and ignore unrelated fingers.
  function handleTouch(event) {
    const touch = Array.from(event.changedTouches).find(contact => contact.touchType === 'stylus');
    if (!touch || tool === 'browse') return;
    const onInk = ink.contains(touch.target);
    if (!onInk && touch.target !== notes) return;
    if ((event.type === 'touchstart' || event.type === 'touchmove') && event.cancelable) event.preventDefault();
    if (!onInk || (tool !== 'pen' && tool !== 'marker')) return;
    const input = {
      target: touch.target, pointerType: 'pen', pointerId: 'stylus-' + touch.identifier,
      isPrimary: true, button: 0, clientX: touch.clientX, clientY: touch.clientY,
      pressure: touch.force || .5, touchOnly: true, preventDefault() {}
    };
    if (event.type === 'touchstart') {
      if (gesture?.pointerType !== 'pen' || gesture.nativeId !== undefined) begin(input);
      if (gesture?.pointerType === 'pen') {
        gesture.nativeId = touch.identifier;
        gesture.id = input.pointerId;
      }
      return;
    }
    if (!gesture || gesture.nativeId !== touch.identifier) return;
    if (event.type === 'touchmove') {
      move(input);
      return;
    }
    if (event.type === 'touchend') {
      input.pressure = touch.force || gesture.mark.points.at(-1)[2];
      move(input);
    }
    finishGesture({ ...input, type: event.type === 'touchend' ? 'pointerup' : 'pointercancel' });
  }

  for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) {
    window.addEventListener(type, panWithFingers, { passive: false, capture: true });
    window.addEventListener(type, handleTouch, { passive: false, capture: true });
  }
  window.addEventListener('blur', () => {
    fingerPan = null;
    finishGesture();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      fingerPan = null;
      finishGesture();
      persist();
    }
  });
  window.addEventListener('resize', refresh);
  window.addEventListener('pagehide', () => {
    finishGesture();
    persist();
  });

  for (const button of toolButtons) {
    button.addEventListener('click', event => {
      if (button === eraseButton && heldEraser && event.detail > 0) return;
      setTool(button.dataset.tool);
      if (more.contains(button)) {
        setMore(false);
        moreButton.focus({ preventScroll: true });
      }
      if (tool === 'note') announce('點選課程內容以放置標記');
    });
  }
  moreButton.addEventListener('click', () => setMore(more.hidden));
  document.addEventListener('click', event => { if (!toolbar.contains(event.target)) setMore(false); });
  colorInput.addEventListener('input', () => {
    chooseColor(colorInput.value);
  });
  colorInput.addEventListener('click', () => bounceHighlight(colorInput.previousElementSibling));
  sizes.addEventListener('click', event => {
    const button = event.target.closest('[data-size]');
    if (!button) return;
    size[styleKey()] = Number(button.dataset.size);
    for (const option of sizes.querySelectorAll('button')) option.setAttribute('aria-pressed', String(option === button));
    alignSizeHighlight();
  });
  fingerDrawing.addEventListener('change', () => {
    fingerPan = null;
    page.dataset.fingerDrawing = String(fingerDrawing.checked);
    try { localStorage.setItem(STORAGE_KEY + '-finger', String(fingerDrawing.checked)); } catch { /* Preference stays in this tab. */ }
  });
  undo.addEventListener('click', () => changeHistory('undo'));
  redo.addEventListener('click', () => changeHistory('redo'));
  deleteMark.addEventListener('click', () => {
    if (!selected) return;
    const before = snapshot();
    removeMark(selected);
    record(before);
    moreButton.focus({ preventScroll: true });
  });
  function showClearDialog() {
    if (clearButton.disabled || clearDialog.open) return;
    byId('clearMarksTitle').textContent = page.dataset.goalFocus ? '清除此聚焦的標記？' : '清除此檢視的標記？';
    clearDialog.returnValue = '';
    clearDialog.showModal();
  }

  let erasePress;
  let heldEraser = false;
  function endErasePress(event) {
    if (!erasePress || (event.type !== 'blur' && erasePress.id !== event.pointerId)) return;
    clearTimeout(erasePress.timer);
    erasePress = null;
  }

  eraseButton.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return;
    heldEraser = false;
    if (erasePress) clearTimeout(erasePress.timer);
    erasePress = null;
    if (clearButton.disabled) return;
    erasePress = {
      id: event.pointerId, x: event.clientX, y: event.clientY,
      timer: setTimeout(() => {
        erasePress = null;
        heldEraser = true;
        showClearDialog();
      }, 500)
    };
  });
  eraseButton.addEventListener('pointermove', event => {
    if (erasePress && Math.hypot(event.clientX - erasePress.x, event.clientY - erasePress.y) > 10) endErasePress(event);
  });
  eraseButton.addEventListener('pointerleave', endErasePress);
  eraseButton.addEventListener('contextmenu', event => event.preventDefault());
  window.addEventListener('pointerup', endErasePress);
  window.addEventListener('pointercancel', endErasePress);
  window.addEventListener('blur', endErasePress);
  clearButton.addEventListener('click', showClearDialog);
  clearDialog.addEventListener('close', () => {
    if (clearDialog.returnValue !== 'clear') return;
    const before = snapshot();
    marks.length = 0;
    selected = null;
    renderAll();
    record(before);
  });
  byId('exportMarks').addEventListener('click', () => {
    const file = new Blob([JSON.stringify({ version: 1, views })], { type: 'application/json' });
    const url = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = url;
    link.download = '文藻教學標記.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  byId('importMarks').addEventListener('click', () => byId('markFile').click());
  byId('markFile').addEventListener('change', async event => {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file) return;
    try {
      if (file.size > 10_000_000) throw new Error('Invalid size');
      const data = JSON.parse(await file.text());
      if (!validDocument(data)) throw new Error('Invalid format');
      finishGesture();
      let added = 0;
      for (const [key, imported] of Object.entries(data.views)) {
        const target = views[key] ||= [];
        const ids = new Set(target.map(mark => mark.id));
        const before = JSON.stringify(target);
        for (const mark of imported) {
          if (ids.has(mark.id)) continue;
          target.push(mark);
          ids.add(mark.id);
          added++;
        }
        record(before, JSON.stringify(target), key);
      }
      renderAll();
      updateActions();
      showToast(added ? `已匯入 ${added} 個標記` : '沒有可新增的標記');
    } catch {
      showToast('匯入失敗，請選擇有效的文藻教學標記檔。');
    }
  });
  const install = byId('installApp');
  let installPrompt;
  install.hidden = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    installPrompt = event;
  });
  window.addEventListener('appinstalled', () => { install.hidden = true; });
  install.addEventListener('click', async () => {
    if (!installPrompt) {
      byId('installAppModal').showModal();
      return;
    }
    const prompt = installPrompt;
    installPrompt = undefined;
    try { await prompt.prompt(); } catch { byId('installAppModal').showModal(); }
  });

  const presentation = byId('presentationMode');
  presentation.addEventListener('click', () => {
    const active = document.body.classList.toggle('teaching-presentation');
    presentation.setAttribute('aria-pressed', String(active));
    if (active) {
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    }
    setMore(false);
    moreButton.focus({ preventScroll: true });
    refresh();
  });

  document.addEventListener('fullscreenchange', () => {
    if (document.fullscreenElement || !document.body.classList.contains('teaching-presentation')) return;
    document.body.classList.remove('teaching-presentation');
    presentation.setAttribute('aria-pressed', 'false');
    refresh();
  });

  document.addEventListener('keydown', event => {
    if (document.querySelector('dialog[open]')) return;
    if (event.key === 'Escape' && (!more.hidden || tool !== 'browse')) {
      if (!more.hidden) {
        setMore(false);
        moreButton.focus({ preventScroll: true });
      } else setTool('browse');
      event.preventDefault();
    }
    if (event.target.closest?.('input, textarea, select, [contenteditable]')) return;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      changeHistory(event.shiftKey ? 'redo' : 'undo');
    }
  });
  setTool('browse');
  return { mount, setView, setFocus };
}
