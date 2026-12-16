/**
 * 途中失敗時のロールバック用ファイルスナップショット取得・復元モジュール
 */

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

/** ロールバック用の単一ファイルスナップショット */
export interface FileSnapshot {
  filePath: string;
  existed: boolean;
  content: Buffer | null;
  /** スナップショット取得時点で存在しなかった作成対象ディレクトリ（子から親の順） */
  createdDirs: string[];
}

function collectMissingParentDirs(filePath: string): string[] {
  const missing: string[] = [];
  let current = path.dirname(path.resolve(filePath));
  while (!existsSync(current)) {
    missing.push(current);
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return missing;
}

/**
 * 書き換え・新規生成される可能性があるファイル群の実行前状態をメモリへ保存する
 */
export function captureFileSnapshots(
  filePaths: readonly (string | null | undefined)[],
): FileSnapshot[] {
  const seen = new Set<string>();
  const snapshots: FileSnapshot[] = [];

  for (const rawPath of filePaths) {
    if (!rawPath) continue;
    const filePath = path.resolve(rawPath);
    if (seen.has(filePath)) continue;
    seen.add(filePath);

    const existed = existsSync(filePath);
    snapshots.push({
      filePath,
      existed,
      content: existed ? readFileSync(filePath) : null,
      createdDirs: existed ? [] : collectMissingParentDirs(filePath),
    });
  }

  return snapshots;
}

/**
 * 保存したスナップショットから全対象ファイルを元状態へ復元（または新規ファイルを削除）する
 */
export function restoreFileSnapshots(snapshots: readonly FileSnapshot[]): void {
  const errors: Error[] = [];
  const dirsToCleanup: string[] = [];

  for (const snapshot of snapshots) {
    try {
      if (snapshot.existed) {
        mkdirSync(path.dirname(snapshot.filePath), { recursive: true });
        writeFileSync(snapshot.filePath, snapshot.content ?? Buffer.alloc(0));
      } else {
        if (existsSync(snapshot.filePath)) {
          rmSync(snapshot.filePath, { force: true });
        }
        dirsToCleanup.push(...snapshot.createdDirs);
      }
    } catch (err) {
      errors.push(err instanceof Error ? err : new Error(String(err)));
    }
  }

  // 深い階層のディレクトリから順に、空の場合のみ安全に削除する
  const seenDirs = new Set<string>();
  const sortedDirs = dirsToCleanup
    .filter((dir) => {
      if (seenDirs.has(dir)) return false;
      seenDirs.add(dir);
      return true;
    })
    .sort((a, b) => b.length - a.length);

  for (const dir of sortedDirs) {
    try {
      if (existsSync(dir) && readdirSync(dir).length === 0) {
        rmdirSync(dir);
      }
    } catch (err) {
      errors.push(err instanceof Error ? err : new Error(String(err)));
    }
  }

  if (errors.length > 0) {
    const detail = errors.map((e) => e.message).join("; ");
    throw new Error(`ファイルロールバック中にエラーが発生しました: ${detail}`);
  }
}
