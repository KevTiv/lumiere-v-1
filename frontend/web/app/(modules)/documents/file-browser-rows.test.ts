import assert from 'node:assert/strict';
import test from 'node:test';

import { documentNameFromFile, toBrowserFiles, toBrowserFolders } from './file-browser-rows';

const labels = new Map([['aa11', 'Grace Hopper']]);

const documents = [
  { id: 1n, name: 'Budget', fileName: 'budget.xlsx', mimetype: 'application/octet-stream', fileSize: 2048n, folderId: 5n, writeUid: 'AA11', writeDate: { microsSinceUnixEpoch: 2_000_000_000n } },
  { id: 2n, name: '', fileName: 'scan.pdf', mimetype: 'application/pdf', fileSize: 1024n, folderId: 5n, writeDate: { microsSinceUnixEpoch: 3_000_000_000n } },
  { id: 3n, name: 'Loose', fileName: 'loose.txt', mimetype: 'text/plain', fileSize: 10n, isShared: true },
  { id: 4n, name: 'Gone', fileName: 'gone.txt', mimetype: 'text/plain', fileSize: 10n, folderId: 5n, isDeleted: true },
];

test('documents become browser files, without deleted ones', () => {
  const files = toBrowserFiles(documents, labels);
  assert.deepEqual(files.map((f) => f.id), ['1', '2', '3']);
  assert.equal(files[0]!.modifiedBy, 'Grace Hopper');
  assert.equal(files[1]!.name, 'scan.pdf');
  assert.equal(files[1]!.modifiedBy, '—');
  assert.equal(files[2]!.folderId, null);
  assert.equal(files[2]!.isShared, true);
  assert.equal(files[0]!.updatedAt, 2_000_000);
});

test('folders sum their files and skip hidden ones', () => {
  const files = toBrowserFiles(documents, labels);
  const folders = toBrowserFolders(
    [
      { id: 6n, name: 'Empty', sequence: 2 },
      { id: 5n, name: 'Finance', sequence: 1, writeDate: { microsSinceUnixEpoch: 1_000_000_000n } },
      { id: 7n, name: 'Hidden', isHidden: true },
    ],
    files,
  );
  assert.deepEqual(folders.map((f) => f.name), ['Finance', 'Empty']);
  assert.equal(folders[0]!.fileCount, 2);
  assert.equal(folders[0]!.parentId, null);
  assert.equal(folders[0]!.totalSize, 3072);
  assert.equal(folders[0]!.updatedAt, 3_000_000);
  assert.equal(folders[1]!.updatedAt, null);
});

test('folder ancestry contains only actor-visible parents, including visible branches below hidden ancestors', () => {
  const folders = toBrowserFolders(
    [
      { id: 5n, name: 'Finance' },
      { id: 6n, name: 'Invoices', parentId: 5n },
      { id: 7n, name: 'Confidential', parentId: 5n, isHidden: true },
      { id: 8n, name: 'Shared child', parentId: 7n },
      { id: 9n, name: 'Other branch', parentId: 999n },
      { id: 10n, name: 'Self reference', parentId: 10n },
    ],
    [],
  );
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  assert.equal(byId.get('6')!.parentId, '5');
  assert.equal(byId.get('8')!.parentId, null);
  assert.equal(byId.get('9')!.parentId, null);
  assert.equal(byId.get('10')!.parentId, null);
  assert.equal(byId.has('7'), false);
  assert.doesNotMatch(JSON.stringify(folders), /Confidential|999/);
});

test('folder counts and size use only the actor-visible file projection', () => {
  const visibleFiles = toBrowserFiles([documents[0]!], labels);
  const rows = [{ id: 5n, name: 'Finance', documentCount: 100, parentId: null }];
  const [folder] = toBrowserFolders(rows, visibleFiles);
  assert.equal(folder!.fileCount, 1);
  assert.equal(folder!.totalSize, 2048);
  assert.equal(folder!.updatedAt, 2_000_000);
});

test('missing or invalid file sizes stay unavailable and do not become zero totals', () => {
  const files = toBrowserFiles([
    { ...documents[0]!, fileSize: null },
    { ...documents[1]!, fileSize: 'not-a-size' },
    { ...documents[2]!, fileSize: 0 },
  ], labels);
  assert.deepEqual(files.map((file) => file.size), [null, null, 0]);
  const [folder] = toBrowserFolders([{ id: 5n, name: 'Finance' }], files);
  assert.equal(folder!.totalSize, null);
  assert.equal(folder!.fileCount, 2);
});

test('an uploaded file is named after its file name', () => {
  assert.equal(documentNameFromFile('Q3 report.final.pdf'), 'Q3 report.final');
  assert.equal(documentNameFromFile('.env'), '.env');
  assert.equal(documentNameFromFile('README'), 'README');
});


test('creation metadata stays separate when a document has no modification timestamp', () => {
  const [file] = toBrowserFiles([{
    ...documents[2]!,
    createDate: { microsSinceUnixEpoch: 4_000_000_000n },
  }], labels);
  assert.equal(file!.createdAt, 4_000_000);
  assert.equal(file!.updatedAt, null);
  assert.equal(file!.modifiedBy, '—');
});

test('folder totals match a direct scan and only visit each file once per refresh', () => {
  const folders = Array.from({ length: 64 }, (_, id) => ({
    id,
    name: String(id),
    sequence: id,
    isHidden: id % 11 === 0,
    writeDate: 1100,
  }));
  const files = toBrowserFiles(
    Array.from({ length: 512 }, (_, id) => ({
      ...documents[0]!,
      id: BigInt(id),
      fileSize: id % 29 ? id : null,
      folderId: id % 17 ? id % 70 : null,
      writeDate: id % 7 ? id + 1000 : null,
    })),
    labels,
  );
  let reads = 0;
  const counted = files.map((file) => ({
    ...file,
    get folderId() {
      reads++;
      return file.folderId;
    },
  }));
  const projected = toBrowserFolders(folders, counted);
  assert.equal(reads, files.length);
  assert.equal(projected.length, folders.filter((folder) => !folder.isHidden).length);
  for (const folder of projected) {
    const own = files.filter((file) => file.folderId === folder.id);
    assert.equal(folder.fileCount, own.length);
    assert.equal(
      folder.totalSize,
      own.some((file) => file.size == null) ? null : own.reduce((total, file) => total + file.size!, 0),
    );
    assert.equal(folder.updatedAt, Math.max(1100, ...own.map((file) => file.updatedAt ?? 0)));
  }
});

test('a refreshed snapshot replaces cached totals after a file move or loss of access', () => {
  const folders = [
    { id: 5, name: 'Budget', sequence: 1 },
    { id: 6, name: 'Archive', sequence: 2 },
  ];
  const cached = toBrowserFiles(documents, labels);
  const old = toBrowserFolders(folders, cached);
  const refreshed = toBrowserFolders(folders, [{ ...cached[0]!, folderId: '6' }]);
  assert.deepEqual(
    refreshed.map(({ fileCount, totalSize, updatedAt }) => [fileCount, totalSize, updatedAt]),
    [
      [0, 0, null],
      [1, 2048, 2_000_000],
    ],
  );
  assert.deepEqual(toBrowserFolders(folders, cached), old);
});

test('a folder with more files than the JS argument limit can still be displayed', () => {
  const file = toBrowserFiles(documents, labels)[0]!;
  const files = Array<typeof file>(150_000).fill(file);
  const [folder] = toBrowserFolders([{ id: 5, name: 'Budget' }], files);
  assert.equal(folder!.fileCount, files.length);
  assert.equal(folder!.totalSize, files.length * 2048);
  assert.equal(folder!.updatedAt, 2_000_000);
});
