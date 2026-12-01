// Card model for Gotcha! The Card & Marble Game: two standard 52 card decks plus
// four jokers.

export const SUITS = ['S', 'H', 'D', 'C'];
export const SUIT_SYMBOL = { S: '\u2660', H: '\u2665', D: '\u2666', C: '\u2663' };
export const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];

export function buildDeck() {
  const deck = [];
  for (let d = 1; d <= 2; d += 1) {
    for (const suit of SUITS) {
      for (const rank of RANKS) {
        deck.push({ id: `${d}${suit}${rank}`, rank, suit });
      }
    }
  }
  for (let j = 1; j <= 4; j += 1) {
    deck.push({ id: `JK${j}`, rank: 'JOKER', suit: null });
  }
  return deck;
}

export function shuffle(cards, rand = Math.random) {
  const out = cards.slice();
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

export function kindOf(card) {
  if (!card) return null;
  switch (card.rank) {
    case 'JOKER':
      return 'joker';
    case 'A':
      return 'ace';
    case 'K':
      return 'king';
    case 'Q':
      return 'queen';
    case 'J':
      return 'jack';
    case '7':
      return 'seven';
    case '4':
      return 'four';
    default:
      return 'number';
  }
}

export function isGetOutKind(kind) {
  return kind === 'ace' || kind === 'king' || kind === 'joker';
}

export function isRed(card) {
  return card && (card.suit === 'H' || card.suit === 'D');
}

export function cardLabel(card) {
  if (!card) return '?';
  if (card.rank === 'JOKER') return 'Joker';
  return `${card.rank}${SUIT_SYMBOL[card.suit] || ''}`;
}
