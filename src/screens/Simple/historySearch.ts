import {useEffect, useState} from 'react';

import {chatSessionStore} from '../../store';

/** Waits for a pause in typing before the messages are read. */
const TYPING_PAUSE_MS = 250;
/** Few enough that the 1st results show early and new typing stops the rest. */
const CHATS_PER_READ = 20;

export interface MessageSearch {
  /** The matching part of a message, by chat id. */
  excerpts: ReadonlyMap<string, string>;
  state: 'done' | 'searching' | 'failed';
  retry: () => void;
}

const NONE: ReadonlyMap<string, string> = new Map();

/**
 * Looks for `term` in the messages of all saved chats, newest chat first.
 * Searches again when `isActive` turns true: a chat can have new messages.
 */
export function useMessageSearch(
  term: string,
  isActive: boolean,
): MessageSearch {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    term: string;
    excerpts: ReadonlyMap<string, string>;
    state: MessageSearch['state'];
  }>({term: '', excerpts: NONE, state: 'done'});
  // The list can arrive after the search text, as after a failed read.
  const chatCount = chatSessionStore.sessions.length;

  useEffect(() => {
    if (!term || !isActive) {
      return undefined;
    }
    let isCurrent = true;
    setResult({term, excerpts: NONE, state: 'searching'});
    const search = async () => {
      const ids = [...chatSessionStore.sessions]
        .sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
        .map(({id}) => id);
      let excerpts = NONE;
      try {
        for (let i = 0; i < ids.length; i += CHATS_PER_READ) {
          const found = await chatSessionStore.findInMessages(
            ids.slice(i, i + CHATS_PER_READ),
            term,
          );
          if (!isCurrent) {
            return;
          }
          if (found.size > 0) {
            excerpts = new Map([...excerpts, ...found]);
            setResult({term, excerpts, state: 'searching'});
          }
        }
        if (isCurrent) {
          setResult({term, excerpts, state: 'done'});
        }
      } catch (error) {
        console.error('Failed to search the messages:', error);
        if (isCurrent) {
          setResult({term, excerpts, state: 'failed'});
        }
      }
    };
    const timer = setTimeout(search, TYPING_PAUSE_MS);
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [term, isActive, chatCount, attempt]);

  const retry = () => setAttempt(n => n + 1);
  if (!term) {
    return {excerpts: NONE, state: 'done', retry};
  }
  // Right after typing, the result still belongs to the text before.
  return result.term === term
    ? {excerpts: result.excerpts, state: result.state, retry}
    : {excerpts: NONE, state: 'searching', retry};
}
