import {Model} from '@nozbe/watermelondb';
import {field, text} from '@nozbe/watermelondb/decorators';

export default class DocChunk extends Model {
  static table = 'doc_chunks';

  static associations = {
    documents: {type: 'belongs_to' as const, key: 'document_id'},
  };

  @text('document_id') documentId!: string;
  @field('page') page!: number;
  @field('chunk_index') chunkIndex!: number;
  @field('char_start') charStart!: number;
  @field('char_end') charEnd!: number;
  // @text trims what it stores; the text has to match charStart and charEnd
  @field('text') text!: string;
  @field('created_at') createdAt!: number;
}
