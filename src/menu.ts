import logoUrl from '../images/logo.png';
import { audio } from './audio';
import { ROUNDS, rulesFor, themeClass, themeOf, tierOf, type Mode, type RoundInfo, type Rules } from './content';
import { MODE_NAMES, goalText, modePicker } from './modes';
import { progress } from './progress';
import { rankBar, rewardsGuide, starRow } from './rewards';
import type { RoundStart } from './round';
import { h, icon, setScreen, showLayer, signed } from './ui';

const capitalize = (s: string) => s[0].toUpperCase() + s.slice(1);

/** Главный экран. Промис — какой раунд начать и в каком режиме; раунд 0 — обучение. */
export function showMenu(): Promise<RoundStart> {
  return new Promise((resolve) => {
    const play = (round: number, mode: Mode = 'calm') => resolve({ round, mode });

    const render = () => {
      const next = progress.nextRound();
      const played = ROUNDS.filter((r) => progress.record(r.round));
      // Пока игрок в меню, заранее качаем голос следующего раунда.
      if (next) audio.load(ROUNDS[next - 1].dictationUrl).catch(() => {});

      const skipLesson = () => {
        progress.markTutorialDone();
        render();
      };

      const list = played.length
        ? [
            h('h3', { class: 'section-title' }, 'Сыгранные раунды'),
            h('ul', { class: 'round-list' }, ...played.map((r) => roundItem(r, () => replay(r.round)))),
          ]
        : [];

      const screen = h(
        'div',
        { class: 'screen menu paper-bg' },
        h(
          'div',
          { class: 'menu-inner' },
          h('img', { class: 'menu-logo', src: logoUrl, alt: 'Художник-склеротик' }),
          profileCard(),
          nextCard(next, played.length > 0, play, skipLesson),
          next !== 0 &&
            h('div', { class: 'help-row' }, h('button', { class: 'help-btn', onclick: () => play(0) }, icon('pencil'), 'Обучение')),
          ...list,
        ),
      );

      /** Переигровка из списка: в раундах с выбором режима сначала спрашиваем режим. */
      const replay = (round: number) => {
        if (tierOf(round).modes.length === 1) {
          play(round, tierOf(round).modes[0].mode);
          return;
        }
        const picker = modePicker(round);
        const dialog = h(
          'div',
          { class: 'overlay' },
          h(
            'div',
            { class: 'dialog' },
            h('h2', {}, `Раунд ${round}`),
            h('p', {}, 'Выберите режим. Перед игрой — реклама.'),
            picker.el,
            h('button', { class: 'btn', onclick: () => play(round, picker.rules().mode) }, icon('play'), 'Играть'),
            h('button', { class: 'btn btn-light', onclick: () => dialog.remove() }, 'Отмена'),
          ),
        );
        showLayer(dialog);
      };

      setScreen(screen);
    };

    render();
  });
}

/** Звание, баллы и звёзды игрока. По нажатию — лестница званий и правила наград. */
function profileCard() {
  const stars = () =>
    h('div', { class: 'profile-stars' }, h('span', { class: 'star on' }, icon('star')), h('b', {}, String(progress.totalStars)), `из ${progress.allStars}`);
  const open = () => {
    const dialog = h(
      'div',
      { class: 'overlay' },
      h(
        'div',
        { class: 'dialog rewards-dialog' },
        h('h2', {}, 'Награды'),
        h('div', { class: 'rewards-head' }, rankBar(progress.rank, progress.score), stars()),
        rewardsGuide(progress.rank),
        h('button', { class: 'btn', onclick: () => dialog.remove() }, 'Понятно'),
      ),
    );
    showLayer(dialog);
  };
  return h(
    'button',
    { class: 'profile-card', onclick: open, 'aria-label': 'Награды и звания' },
    rankBar(progress.rank, progress.score),
    stars(),
  );
}

function nextCard(next: number | null, playedAny: boolean, play: (round: number, mode?: Mode) => void, skipLesson: () => void) {
  if (next === 0) {
    return h(
      'section',
      { class: 'next-card lesson' },
      h('div', { class: 'next-kicker' }, 'Начните с обучения'),
      h('h2', {}, 'Раунд 0'),
      h('p', {}, 'Пять слов без спешки: два режима игры, рисование и все способы ходить по ячейкам.'),
      h('button', { class: 'btn btn-yellow btn-lg', onclick: () => play(0) }, icon('play'), 'Играть'),
      h('button', { class: 'next-skip', onclick: skipLesson }, 'Я уже умею играть'),
    );
  }
  if (next === null) {
    return h(
      'section',
      { class: 'next-card' },
      h('h2', {}, 'Все раунды пройдены!'),
      h('p', {}, 'Новые раунды скоро появятся. А пока можно переиграть любой из сыгранных.'),
    );
  }
  const info = ROUNDS[next - 1];
  // Раунд уже играли, но не прошли: повторить его можно после рекламы.
  const record = progress.record(next);
  const card = h('section', { class: 'next-card' });
  // Карточка окрашивается под выбранный режим, как и сам раунд.
  const paint = (rules: Rules) => (card.className = `next-card ${themeClass(themeOf(rules))}`);
  const picker = modePicker(next, paint);
  paint(picker.rules());
  card.append(
    h('div', { class: 'next-kicker' }, record ? 'Повторите раунд' : playedAny ? 'Следующий раунд' : 'Первый раунд'),
    h('h2', {}, `Раунд ${next}`),
    h('p', {}, `Диктует ${info.narrator}`),
    picker.el,
    h(
      'p',
      { class: 'next-goal' },
      record ? `${goalText(next)} — в прошлый раз было ${record.bestCorrect}.` : `${goalText(next)}.`,
    ),
    h(
      'button',
      { class: 'btn btn-yellow btn-lg', onclick: () => play(next, picker.rules().mode) },
      ...(record ? [icon('replay'), 'Повторить', h('small', { class: 'ad-tag' }, 'реклама')] : [icon('play'), 'Играть']),
    ),
  );
  return card;
}

function roundItem(r: RoundInfo, onReplay: () => void) {
  const record = progress.record(r.round)!;
  const rules = rulesFor(r.round, record.bestMode);
  return h(
    'li',
    { class: `round-item ${themeClass(themeOf(rules))} ${record.passed ? 'passed' : 'failed'}` },
    h(
      'div',
      { class: 'round-num' },
      String(r.round),
      h('span', { class: 'round-mark', 'aria-label': record.passed ? 'пройден' : 'не пройден' }, icon(record.passed ? 'check' : 'close')),
    ),
    h('div', { class: 'round-meta' }, h('b', {}, `Раунд ${r.round}`), h('small', {}, `${MODE_NAMES[record.bestMode]} · ${capitalize(r.narrator)}`)),
    h(
      'div',
      { class: `round-result ${record.best < 0 ? 'neg' : 'pos'}` },
      h('b', {}, signed(record.best)),
      starRow(record.stars, 'tiny'),
    ),
    h(
      'button',
      { class: 'replay-btn', onclick: onReplay, 'aria-label': `Переиграть раунд ${r.round} после рекламы` },
      icon('replay'),
      h('small', {}, 'реклама'),
    ),
  );
}
