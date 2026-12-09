type Child = Node | string | null | undefined | false;
type Attrs = Record<string, string | number | boolean | EventListener | null | undefined>;

/** Создаёт элемент: атрибуты, обработчики on* и дочерние узлы одним вызовом. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null || value === false) continue;
    if (typeof value === 'function') el.addEventListener(key.slice(2), value);
    else if (key === 'class') el.className = String(value);
    else el.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children) if (child != null && child !== false) el.append(child);
  return el;
}

const ICONS = {
  play: '<path d="M8 5.5v13l11-6.5z" fill="currentColor"/>',
  pause: '<path d="M8.5 5v14M15.5 5v14" stroke-width="3"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  grid: '<rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  speaker: '<path d="M11 5 6 9H3v6h3l5 4z" fill="currentColor"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9.5 9.5 0 0 1 0 13"/>',
  replay: '<path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1L3.5 8.5"/><path d="M3.5 3.5v5h5"/>',
  star: '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.3l-5.6 2.9 1.1-6.2L3 9.6l6.2-.9z" fill="currentColor"/>',
  close: '<path d="M18 6 6 18M6 6l12 12"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.6 9.4a2.5 2.5 0 1 1 3.4 2.4c-.6.3-1 .8-1 1.5v.5"/><path d="M12 16.9v.2"/>',
  clock: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2.5M10 2.5h4"/>',
  cup: '<path d="M4.5 10h12v3.5a5.5 5.5 0 0 1-5.5 5.5h-1a5.5 5.5 0 0 1-5.5-5.5z"/><path d="M16.5 11.5h1.3a2.5 2.5 0 0 1 0 5h-1.8"/><path d="M8.5 3.5c-.9 1.1.9 2.1 0 3.2M12.5 3.5c-.9 1.1.9 2.1 0 3.2"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/>',
  flame: '<path d="M12 21.5c4 0 6.8-2.7 6.8-6.5 0-3.8-2.7-5.9-4-9.2-.4 2.2-1.5 3.5-2.8 4 .3-2.8-1-5.4-3.2-7.1.2 3.2-2.5 5.4-3.8 8-.6 1.3-1 2.7-1 4.3 0 3.8 3 6.5 8 6.5z" fill="currentColor" stroke="none"/><path d="M12 21.5c-1.9 0-3.2-1.3-3.2-3.1 0-1.9 1.6-2.9 2.4-4.6.9 1 2 1.8 2.4 3.1.7-.4 1.1-1 1.3-1.8.6.9.9 1.9.9 3 0 2-1.6 3.4-3.8 3.4z" fill="#fff3c4" stroke="none"/>',
  brush: '<path d="M19.5 4.5 11 13l-1.5-1.5L18 3z"/><path d="M9.5 11.5 12.5 14.5"/><path d="M9 13c-2.3 0-3.8 1.5-3.8 3.6 0 1.6-.8 2.6-1.7 3.1 3.5.9 8.5-.3 8.5-4z" fill="currentColor"/>',
  palette: '<path d="M12 3.5a8.5 8.5 0 1 0 0 17c1.5 0 2.1-1 1.6-2.2-.5-1.2.3-2.4 1.6-2.4h2.2a3.1 3.1 0 0 0 3.1-3.1C20.5 7.2 16.7 3.5 12 3.5z"/><circle cx="7.6" cy="11.2" r="1.3" fill="currentColor"/><circle cx="10.4" cy="7.4" r="1.3" fill="currentColor"/><circle cx="15" cy="7.6" r="1.3" fill="currentColor"/>',
  frame: '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="m6.5 16.5 4-5 3 3.5 2-2.2 2.5 3.7"/><circle cx="15.5" cy="8.8" r="1.4"/>',
  crown: '<path d="M5 17.5 3.5 7.5l5 4.2L12 5l3.5 6.7 5-4.2-1.5 10z" fill="currentColor" fill-opacity="0.25"/><path d="M5 20.5h14"/>',
  pencil: '<path d="M4 20l1-4L16 5l3 3L8 19z"/><path d="m14 7 3 3"/>',
};

export type IconName = keyof typeof ICONS;

export function icon(name: IconName): SVGElement {
  const tpl = document.createElement('template');
  tpl.innerHTML = `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
  return tpl.content.firstElementChild as SVGElement;
}

const app = document.getElementById('app')!;

export function setScreen(screen: HTMLElement) {
  app.replaceChildren(screen);
}

/** Слой поверх текущего экрана; исчезает вместе с экраном. */
export function showLayer(layer: HTMLElement) {
  app.append(layer);
}

export function plural(n: number, forms: [string, string, string]): string {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return forms[2];
  if (b === 1) return forms[0];
  if (b > 1 && b < 5) return forms[1];
  return forms[2];
}

export const points = (n: number) => plural(n, ['балл', 'балла', 'баллов']);

/** «1 секунда», «3 секунды». */
export const seconds = (n: number) => `${n} ${plural(n, ['секунда', 'секунды', 'секунд'])}`;

export const signed = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '0');
