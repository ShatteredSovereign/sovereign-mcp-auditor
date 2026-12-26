/**
 * @file jsonNesting.ts
 * @description Iterative nesting-depth check for parsed JSON values.
 * Recursive walks overflow the stack on hostile payloads; this walk does not.
 */

/** True when `value` is a JSON object or array. */
function isContainer(value: unknown): value is object {
  return value !== null && typeof value === "object";
}

/** Direct child values of a JSON object or array. */
function childValues(node: object): unknown[] {
  if (Array.isArray(node)) return node;
  return Object.values(node);
}

function pushContainerChildren(stack: Array<{ value: object; depth: number }>, node: object, depth: number): void {
  const children = childValues(node);
  for (let i = children.length - 1; i >= 0; i--) {
    const child = children[i];
    if (isContainer(child)) stack.push({ value: child, depth });
  }
}

/**
 * True when `value` nests objects or arrays deeper than `max`.
 * A primitive has depth 0; `{}` and `[]` have depth 1, matching the JSONC parser.
 */
export function exceedsMaxNesting(value: unknown, max: number): boolean {
  if (!isContainer(value)) return false;
  const stack: Array<{ value: object; depth: number }> = [{ value, depth: 1 }];
  while (stack.length > 0) {
    const item = stack.pop();
    if (item === undefined) continue;
    if (item.depth > max) return true;
    pushContainerChildren(stack, item.value, item.depth + 1);
  }
  return false;
}
