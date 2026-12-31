import * as React from 'react';

import {shallowEqual} from '../../utils/shallowEqual';

/**
 * Returns `items` with every item that did not change replaced by the object of
 * the previous render, and the previous array when none changed. ChatView builds
 * its rows anew on each render; without this, every `Message` gets a new object
 * and renders again on each streamed token and each typed character.
 */
export const useStableItems = <T extends {id: string}>(items: T[]): T[] => {
  const previousRef = React.useRef<T[]>([]);
  const previous = previousRef.current;
  const previousById = new Map(previous.map(item => [item.id, item]));

  const stable = items.map(item => {
    const old = previousById.get(item.id);
    return old && shallowEqual(old, item) ? old : item;
  });
  previousRef.current = shallowEqual(previous, stable) ? previous : stable;
  return previousRef.current;
};
