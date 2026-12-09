import { QUIZ_SIZE, ROUNDS, tierOf, type Rules } from './content';
import { h, icon, plural, points, signed, type IconName } from './ui';

/**
 * Награды за игру.
 * Звёзды — до трёх за раунд, по числу верных ответов (пороги — stars в TIERS). Одна звезда — раунд пройден.
 * Звания — за баллы. Звание даётся по лучшему счёту за всю игру, поэтому неудачный раунд его не отнимает.
 * Серия — с третьего верного ответа подряд каждый следующий верный приносит бонусный балл.
 */

export const MAX_STARS = 3;
export const ALL_STARS = ROUNDS.length * MAX_STARS;

export function starsFor(round: number, correct: number): number {
  return tierOf(round).stars.filter((need) => correct >= need).length;
}

/** Сколько верных ответов нужно на следующую звезду; null — звёзд уже три. */
export function nextStarNeed(round: number, stars: number): number | null {
  return stars < MAX_STARS ? tierOf(round).stars[stars] : null;
}

export const starWord = (n: number) => plural(n, ['звезда', 'звезды', 'звёзд']);

/** Три звезды в ряд, заработанные закрашены. */
export function starRow(count: number, cls = ''): HTMLElement {
  return h(
    'div',
    { class: `stars ${cls}`, role: 'img', 'aria-label': `${count} ${starWord(count)} из ${MAX_STARS}` },
    ...Array.from({ length: MAX_STARS }, (_, i) => h('span', { class: i < count ? 'star on' : 'star' }, icon('star'))),
  );
}

/** Пороги звёзд раунда: «★ 5 · ★★ 7 · ★★★ 9 верных из 9». */
export function starGoals(round: number): HTMLElement {
  return h(
    'div',
    { class: 'star-goals' },
    ...tierOf(round).stars.map((need, i) => h('span', { class: 'star-goal' }, starRow(i + 1, 'tiny only'), h('b', {}, String(need)))),
    h('small', {}, `верных из ${QUIZ_SIZE}`),
  );
}

// ——— Звания ———

export interface Rank {
  title: string;
  /** «до «Ученика»» — название в родительном падеже. */
  genitive: string;
  /** С какого счёта даётся. */
  from: number;
  icon: IconName;
  color: string;
}

export const RANKS: Rank[] = [
  { title: 'Склеротик', genitive: 'Склеротика', from: 0, icon: 'help', color: '#8d8299' },
  { title: 'Ученик', genitive: 'Ученика', from: 15, icon: 'pencil', color: '#2f9e57' },
  { title: 'Подмастерье', genitive: 'Подмастерья', from: 40, icon: 'brush', color: '#127a6c' },
  { title: 'Художник с памятью', genitive: 'Художника с памятью', from: 80, icon: 'palette', color: '#2b50b8' },
  { title: 'Мастер набросков', genitive: 'Мастера набросков', from: 140, icon: 'frame', color: '#6a2ea8' },
  { title: 'Гений памяти', genitive: 'Гения памяти', from: 220, icon: 'crown', color: '#d98a00' },
];

/** Звание по лучшему счёту за игру. */
export function rankIndex(peak: number): number {
  let i = 0;
  while (i + 1 < RANKS.length && peak >= RANKS[i + 1].from) i++;
  return i;
}

/** Значок звания: цветной кружок с рисунком. */
export function rankEmblem(rank: Rank, cls = ''): HTMLElement {
  return h('span', { class: `emblem ${cls}`, style: `--emblem: ${rank.color}`, 'aria-hidden': 'true' }, icon(rank.icon));
}

export const nextRankOf = (rank: number): Rank | null => RANKS[rank + 1] ?? null;

/** Сколько баллов не хватает до следующего звания; null — звание высшее. */
export function pointsToNext(rank: number, score: number): number | null {
  const next = nextRankOf(rank);
  return next ? Math.max(next.from - score, 1) : null;
}

/** Звание с полосой до следующего: в меню и в итогах раунда. */
export function rankBar(rank: number, score: number, cls = ''): HTMLElement {
  const current = RANKS[rank];
  const next = nextRankOf(rank);
  const left = pointsToNext(rank, score);
  // Полоса считается по текущему счёту: если он упал ниже порога звания, она пустая, но звание остаётся.
  const share = next ? Math.min(Math.max((score - current.from) / (next.from - current.from), 0), 1) : 1;
  return h(
    'div',
    { class: `rank-bar ${cls}` },
    rankEmblem(current),
    h(
      'div',
      { class: 'rank-info' },
      h('b', {}, current.title),
      h('div', { class: 'rank-track' }, h('i', { style: `width: ${Math.round(share * 100)}%` })),
      h('small', {}, next && left !== null ? `до «${next.genitive}» ещё ${left} ${points(left)}` : 'Высшее звание!'),
    ),
  );
}

/** Три строки о наградах: звёзды, серия, звания. */
export function rewardsRules(): HTMLElement {
  return h(
    'ul',
    { class: 'rewards-rules' },
    h('li', {}, starRow(1, 'tiny only'), h('span', {}, 'Звёзды — за верные ответы. Одна звезда открывает следующий раунд, две и три — за ещё больше отгаданных слов.')),
    h('li', {}, h('span', { class: 'flame' }, icon('flame')), h('span', {}, `Серия: с ${STREAK_FROM}-го верного ответа подряд каждый верный — ещё ${signed(STREAK_BONUS)}.`)),
    h('li', {}, rankEmblem(RANKS[1], 'tiny'), h('span', {}, `Звания — за баллы: от «${RANKS[0].genitive}» до «${RANKS[RANKS.length - 1].genitive}». Неудачный раунд звание не отнимает.`)),
  );
}

/** Лестница званий и правила наград: открывается из меню. */
export function rewardsGuide(rank: number): HTMLElement {
  return h(
    'div',
    { class: 'rewards-guide' },
    h(
      'ol',
      { class: 'rank-ladder' },
      ...RANKS.map((r, i) =>
        h(
          'li',
          { class: i < rank ? 'done' : i === rank ? 'current' : 'locked' },
          rankEmblem(r, 'small'),
          h('b', {}, r.title),
          h('small', {}, i === rank ? 'вы здесь' : r.from ? `${r.from} ${points(r.from)}` : 'старт'),
        ),
      ),
    ),
    rewardsRules(),
  );
}

/** Окно «Новое звание!» поверх итогов. */
export function rankUpDialog(rank: number, score: number, onClose: () => void): HTMLElement {
  const next = nextRankOf(rank);
  const left = pointsToNext(rank, score);
  const layer = h(
    'div',
    { class: 'overlay rank-up' },
    h(
      'div',
      { class: 'dialog' },
      h('div', { class: 'rank-up-kicker' }, 'Новое звание!'),
      rankEmblem(RANKS[rank], 'large'),
      h('h2', {}, RANKS[rank].title),
      h('p', {}, next && left !== null ? `Следующее — «${next.title}»: ещё ${left} ${points(left)}.` : 'Это высшее звание. Вы — гений памяти!'),
      h('button', { class: 'btn btn-yellow', onclick: () => (layer.remove(), onClose()) }, 'Ура!'),
    ),
  );
  return layer;
}

// ——— Серия верных ответов ———

export const STREAK_FROM = 3;
export const STREAK_BONUS = 1;

export interface AnswerScore {
  /** Баллы за сам ответ: за верный — плюс, за неверный — минус. */
  points: number;
  /** Бонус за серию, если она идёт. */
  bonus: number;
  /** Сколько верных ответов подряд, вместе с этим. */
  streak: number;
}

/** Счёт опроса: баллы режима за ответы и бонусы за серии верных ответов. */
export class QuizScore {
  score = 0;
  correct = 0;
  bonus = 0;
  streak = 0;
  bestStreak = 0;

  constructor(private readonly rules: Pick<Rules, 'right' | 'wrong'>) {}

  answer(ok: boolean): AnswerScore {
    if (!ok) {
      this.streak = 0;
      this.score -= this.rules.wrong;
      return { points: -this.rules.wrong, bonus: 0, streak: 0 };
    }
    this.correct++;
    this.streak++;
    this.bestStreak = Math.max(this.bestStreak, this.streak);
    const bonus = this.streak >= STREAK_FROM ? STREAK_BONUS : 0;
    this.bonus += bonus;
    this.score += this.rules.right + bonus;
    return { points: this.rules.right, bonus, streak: this.streak };
  }
}
