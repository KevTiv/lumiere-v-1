/**
 * From frontend/web, run this script on both revisions with
 * node --expose-gc --import tsx scripts/benchmark-document-folders.ts
 * Add --jitless before --import to measure without V8's optimizing compiler.
 */
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { toBrowserFiles, toBrowserFolders } from '../app/(modules)/documents/file-browser-rows';

function median(samples: number[]): number {
  return Number(samples.sort((a, b) => a - b)[Math.floor(samples.length / 2)]!.toFixed(3));
}

function measure(run: () => ReturnType<typeof toBrowserFolders>, count: number) {
  const times = [];
  const heap = [];
  run();
  for (let i = 0; i < 5; i++) {
    global.gc?.();
    const before = process.memoryUsage().heapUsed;
    const start = performance.now();
    const result = run();
    times.push(performance.now() - start);
    heap.push((process.memoryUsage().heapUsed - before) / 1024 ** 2);
    assert.equal(
      result.reduce((sum, folder) => sum + folder.fileCount, 0),
      count,
    );
    assert.equal(
      result.reduce((sum, folder) => sum + folder.totalSize!, 0),
      count * 1234,
    );
  }
  return { medianMs: median(times), medianHeapDeltaMiB: median(heap) };
}

for (const [folderCount, fileCount] of [
  [100, 1000],
  [500, 10000],
  [2000, 50000],
] as const) {
  const folders = Array.from({ length: folderCount }, (_, i) => ({
    id: BigInt(i + 1),
    name: 'Folder ' + i,
    sequence: i,
  }));
  const documents = Array.from({ length: fileCount }, (_, i) => ({
    id: BigInt(i + 1),
    fileName: 'x.csv',
    name: 'test ' + i,
    folderId: 1 + (i % folderCount),
    fileSize: 1234,
    mimetype: 'text/csv',
    writeDate: 1760000000000 + i,
  }));
  const labels = new Map<string, string>();
  const files = toBrowserFiles(documents, labels);
  console.log({
    folderCount,
    fileCount,
    folders: measure(() => toBrowserFolders(folders, files), fileCount),
    filesAndFolders: measure(() => toBrowserFolders(folders, toBrowserFiles(documents, labels)), fileCount),
  });
}
