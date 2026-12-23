import {Model} from '@nozbe/watermelondb';
import {field, text} from '@nozbe/watermelondb/decorators';
import {Associations} from '@nozbe/watermelondb/Model';

export default class Document extends Model {
  static table = 'documents';

  static associations: Associations = {
    doc_chunks: {type: 'has_many' as const, foreignKey: 'document_id'},
  };

  @text('title') title!: string;
  // @text trims what it stores, so names and paths use @field
  @field('filename') filename!: string;
  @text('mime_type') mimeType!: string;
  @field('file_path') filePath!: string;
  @field('page_count') pageCount!: number;
  @field('chunk_count') chunkCount!: number;
  @text('embedding_model_id') embeddingModelId?: string;
  @text('status') status!: string;
  @field('created_at') createdAt!: number;
  @field('updated_at') updatedAt!: number;
}
