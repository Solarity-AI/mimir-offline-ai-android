/**
 * Equality for React elements in `toEqual` and friends (#165).
 *
 * In development builds every React element carries `_owner`, the fiber of
 * the component that created it, as an enumerable key. Jest's default deep
 * equality walks it: through the whole fiber graph and into context objects,
 * whose current value outside a render is the context default. React
 * Navigation's defaults throw from their getters ("Couldn't find a navigation
 * context"), so comparing two renders' elements could throw, depending on
 * which double-buffered fiber owned each element.
 *
 * An element is what it renders: its type, key and props. Compare only those.
 */
import type {Tester, TesterContext} from '@jest/expect-utils';

const ELEMENT_TYPES = new Set<symbol>([
  Symbol.for('react.element'),
  Symbol.for('react.transitional.element'),
]);

const isReactElement = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' &&
  value !== null &&
  ELEMENT_TYPES.has((value as {$$typeof?: symbol}).$$typeof as symbol);

export const reactElementEquality: Tester = function (
  this: TesterContext,
  a: unknown,
  b: unknown,
  customTesters: Array<Tester>,
) {
  const aIsElement = isReactElement(a);
  const bIsElement = isReactElement(b);
  if (!aIsElement && !bIsElement) {
    return undefined;
  }
  if (!aIsElement || !bIsElement) {
    return false;
  }
  return (
    a.$$typeof === b.$$typeof &&
    a.type === b.type &&
    a.key === b.key &&
    this.equals(a.props, b.props, customTesters)
  );
};
