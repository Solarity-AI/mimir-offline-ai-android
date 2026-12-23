import {appSchema, tableSchema} from '@nozbe/watermelondb';

// Imported documents and their text chunks, in a database of their own: see
// index.ts. The vectors are in files/rag
export default appSchema({
  version: 1,
  tables: [
    tableSchema({
      name: 'documents',
      columns: [
        {name: 'title', type: 'string'},
        {name: 'filename', type: 'string'},
        {name: 'mime_type', type: 'string'},
        {name: 'file_path', type: 'string'},
        {name: 'page_count', type: 'number'},
        {name: 'chunk_count', type: 'number'},
        {name: 'embedding_model_id', type: 'string', isOptional: true},
        {name: 'status', type: 'string'},
        {name: 'created_at', type: 'number'},
        {name: 'updated_at', type: 'number'},
      ],
    }),
    tableSchema({
      name: 'doc_chunks',
      columns: [
        {name: 'document_id', type: 'string', isIndexed: true},
        {name: 'page', type: 'number'},
        {name: 'chunk_index', type: 'number'}, // Row of the chunk in the document's vector file
        {name: 'char_start', type: 'number'},
        {name: 'char_end', type: 'number'},
        {name: 'text', type: 'string'},
        {name: 'created_at', type: 'number'},
      ],
    }),
  ],
});
