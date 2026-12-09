import { LAST_ROUND, QUIZ_SIZE, TIERS, passOf, rulesFor, tierOf, type Mode, type Rules } from './content';
import { progress } from './progress';
import { h, icon, plural, signed } from './ui';

/** Режимы на экране: названия, плашки, выбор режима, условие прохождения. */

export const MODE_NAMES: Record<Mode, string> = { calm: 'Без таймера', timed: 'С таймером' };

export const modeIcon = (mode: Mode) => icon(mode === 'calm' ? 'cup' : 'clock');

/** «+2 / −1»: баллы за верный и неверный ответ. */
export const rewardText = (r: Rules) => `${signed(r.right)} / ${signed(-r.wrong)}`;

/** «задержка 4 с · +2 / −1» */
export const modeDetails = (r: Rules) => (r.mode === 'timed' ? `задержка ${r.delay} с · ` : '') + rewardText(r);

const words = (n: number) => `${n} ${plural(n, ['слово', 'слова', 'слов'])}`;

/** Что нужно, чтобы пройти раунд: «Чтобы открыть раунд 6, отгадайте 5 слов из 9». */
export function goalText(round: number): string {
  const need = `отгадайте ${words(passOf(round))} из ${QUIZ_SIZE}`;
  return round < LAST_ROUND ? `Чтобы открыть раунд ${round + 1}, ${need}` : `Чтобы пройти игру, ${need}`;
}

/** Небольшая плашка режима для таблицы: значок, баллы и задержка. Название режима — в легенде над таблицей. */
function modeTag(r: Rules): HTMLElement {
  return h(
    'span',
    { class: `mode-tag ${r.mode}`, 'aria-label': `${MODE_NAMES[r.mode]}, ${modeDetails(r)}` },
    modeIcon(r.mode),
    h('b', {}, rewardText(r)),
    r.mode === 'timed' && h('small', {}, `${r.delay} с`),
  );
}

export interface ModePicker {
  el: HTMLElement;
  /** Выбранный режим. */
  rules(): Rules;
}

/**
 * Выбор режима раунда: два варианта с баллами за ответы. Если режим у раунда один, он показан без выбора.
 * Выбор запоминается, и в следующем раунде с выбором игра предложит тот же режим.
 */
export function modePicker(round: number, onChange: (rules: Rules) => void = () => {}): ModePicker {
  const { modes } = tierOf(round);
  let current = rulesFor(round, progress.mode);
  const content = (r: Rules) => [
    modeIcon(r.mode),
    h('b', {}, MODE_NAMES[r.mode]),
    h('span', { class: 'mode-reward' }, h('strong', {}, rewardText(r)), h('small', {}, r.mode === 'timed' ? `задержка ${r.delay} с` : 'голос ждёт')),
  ];

  if (modes.length === 1) {
    const el = h('div', { class: 'mode-picker single' }, h('div', { class: `mode-option ${current.mode}` }, ...content(current)));
    return { el, rules: () => current };
  }

  const options = modes.map((r) =>
    h(
      'button',
      { class: `mode-option ${r.mode}`, type: 'button', role: 'radio', onclick: () => select(r) },
      ...content(r),
    ),
  );
  const mark = () => options.forEach((o, i) => o.setAttribute('aria-checked', String(modes[i] === current)));
  const select = (r: Rules) => {
    if (r === current) return;
    current = r;
    progress.mode = r.mode;
    mark();
    onChange(r);
  };
  mark();
  const el = h('div', { class: 'mode-picker', role: 'radiogroup', 'aria-label': 'Режим раунда' }, ...options);
  return { el, rules: () => current };
}

/** Таблица ступеней сложности: какие раунды в каком режиме, баллы и сколько слов нужно отгадать. */
export function tierTable(): HTMLElement {
  const legend = (mode: Mode) => h('span', { class: `mode-legend ${mode}` }, modeIcon(mode), MODE_NAMES[mode].toLowerCase());
  return h(
    'div',
    { class: 'tiers' },
    h('div', { class: 'tiers-legend' }, legend('calm'), legend('timed')),
    h('div', { class: 'tier tier-head' }, h('small', {}, 'Раунды'), h('small', {}, 'Режим и баллы'), h('small', {}, 'Отгадать')),
    ...TIERS.map((t) =>
      h(
        'div',
        { class: 'tier' },
        h('b', { class: 'tier-rounds' }, `${t.first}–${t.last}`),
        h('div', { class: 'tier-modes' }, ...t.modes.map(modeTag)),
        h('div', { class: 'tier-goal' }, h('b', {}, String(t.stars[0])), h('small', {}, `из ${QUIZ_SIZE}`)),
      ),
    ),
  );
}
