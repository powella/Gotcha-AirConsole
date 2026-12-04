// Which vacated seat, if any, a phone that reconnects without a seat record
// may take back. Kept out of the screen so the rule can be checked headlessly.

// Names the screen makes up when a phone reports no nickname. Two phones with
// no nickname would otherwise look like the same person.
const PLACEHOLDER = /^(guest|bot)\s*\d+$/i;

export function isPlaceholderName(name) {
  return PLACEHOLDER.test(String(name || '').trim());
}

// A nickname only identifies the player who left when it is a real name and it
// points at exactly one seat whose phone is offline. Anything ambiguous falls
// through to a free bot seat, so a newcomer cannot land on someone's marbles.
export function restorableSeat(seats, count, nickname) {
  const name = String(nickname || '').trim();
  if (!name || isPlaceholderName(name)) return null;
  const matches = seats.filter(
    (rec) =>
      rec &&
      rec.bot &&
      !rec.online &&
      rec.seat < count &&
      !isPlaceholderName(rec.name) &&
      String(rec.name || '').trim().toLowerCase() === name.toLowerCase()
  );
  return matches.length === 1 ? matches[0] : null;
}
