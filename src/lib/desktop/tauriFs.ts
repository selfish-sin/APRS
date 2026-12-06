/** 桌面版的文件夹读写：Tauri 的 fs 插件（只在桌面版里加载）。 */
import { exists, mkdir, readDir, readFile, readTextFile, remove, rename, writeFile, writeTextFile } from "@tauri-apps/plugin-fs";
import type { FolderFs } from "./vault";

export const tauriFs: FolderFs = {
  async readText(path) {
    if (!(await exists(path))) return null;
    return readTextFile(path);
  },
  writeText: (path, text) => writeTextFile(path, text),
  async readBytes(path) {
    if (!(await exists(path))) return null;
    return readFile(path);
  },
  writeBytes: (path, data) => writeFile(path, data),
  async list(dir) {
    if (!(await exists(dir))) return [];
    return (await readDir(dir)).filter((e) => e.isFile).map((e) => e.name);
  },
  remove: (path) => remove(path),
  rename: (from, to) => rename(from, to),
  mkdir: (dir) => mkdir(dir, { recursive: true }),
  exists: (path) => exists(path),
};
