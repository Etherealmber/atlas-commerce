/**
 * Compare settings snapshots structurally rather than by object identity.
 * Numeric strings are considered equal to their numeric form so controlled
 * number fields do not stay dirty after returning to the saved value.
 */
export function settingsEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;

  if (typeof left === 'number' && typeof right === 'string' && right.trim() !== '') {
    return Number.isFinite(left) && Number(right) === left;
  }
  if (typeof right === 'number' && typeof left === 'string' && left.trim() !== '') {
    return Number.isFinite(right) && Number(left) === right;
  }

  if (typeof left !== 'object' || left === null || typeof right !== 'object' || right === null) {
    return false;
  }
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  if (Array.isArray(left) && Array.isArray(right) && left.length !== right.length) return false;

  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftRecord);
  const rightKeys = Object.keys(rightRecord);
  if (leftKeys.length !== rightKeys.length) return false;

  return leftKeys.every((key) =>
    Object.prototype.hasOwnProperty.call(rightRecord, key) &&
    settingsEqual(leftRecord[key], rightRecord[key]),
  );
}
