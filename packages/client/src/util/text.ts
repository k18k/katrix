/**
 * `value` without the `char`s at its end, in time linear in its length. A regex such as `/=+$/` is tried again from
 * every position of a long run that is not at the end, which takes quadratic time.
 */
export function withoutTrailing(value: string, char: string) {
  let end = value.length;
  while (end > 0 && value[end - 1] === char) end--;
  return value.slice(0, end);
}
