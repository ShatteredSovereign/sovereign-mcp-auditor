/**
 * @file pathContainment.ts
 * @description Decide whether a path stays inside a folder once symbolic links
 * are followed. Used to keep a workspace's own files from pointing the
 * auditor at the rest of the machine.
 */

import * as fs from "fs";
import * as path from "path";

/** The path with every link resolved; the longest existing ancestor is resolved when the path itself does not exist. */
function realPathOf(target: string): string {
  const absolute = path.resolve(target);
  try {
    return fs.realpathSync.native(absolute);
  } catch {
    const parent = path.dirname(absolute);
    return parent === absolute ? absolute : path.join(realPathOf(parent), path.basename(absolute));
  }
}

/** True when `target`, links followed, is `folder` or inside it. */
export function staysInside(target: string, folder: string): boolean {
  const relative = path.relative(realPathOf(folder), realPathOf(target));
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}
