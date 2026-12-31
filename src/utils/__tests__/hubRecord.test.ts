import {migrateHubRecord} from '../hf';
import {mockHFModel1} from '../../../jest/fixtures/models';

const {gguf, ...record} = mockHFModel1;

describe('migrateHubRecord', () => {
  it('moves the GGUF details of an old record out of specs', () => {
    const old = {...record, specs: {_id: 'a', id: record.id, gguf}};
    expect(migrateHubRecord(old)).toStrictEqual({...record, gguf});
  });

  it('keeps details that already have the hub structure', () => {
    expect(migrateHubRecord(mockHFModel1)).toBe(mockHFModel1);
    const both = {...mockHFModel1, specs: {gguf: {...gguf!, total: 1}}};
    expect(migrateHubRecord(both)).toStrictEqual(mockHFModel1);
  });

  it('drops empty specs without inventing details', () => {
    expect(migrateHubRecord({...record, specs: undefined})).toStrictEqual(
      record,
    );
  });
});
