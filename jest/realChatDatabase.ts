import {Database} from '@nozbe/watermelondb';

import LokiJSAdapter from '../node_modules/@nozbe/./watermelondb/adapters/lokijs';
import {
  ChatSession,
  CompletionSetting,
  GlobalSetting,
  Message,
} from '../src/database/models';
import schema from '../src/database/schema';

export {ChatSession, CompletionSetting, GlobalSetting, Message};

/** The chats in memory instead of the mock, as in `realDatabase.ts`. */
export const database = new Database({
  adapter: new LokiJSAdapter({
    schema,
    useWebWorker: false,
    useIncrementalIndexedDB: false,
    // Saving on a timer would keep Jest from ending.
    extraLokiOptions: {autosave: false},
  }),
  modelClasses: [ChatSession, Message, CompletionSetting, GlobalSetting],
});
