import assert from "node:assert/strict";
import test from "node:test";

import { fileSystemPath } from "../ui/src/paths.js";

test("joins Unix roots and virtual paths", () => {
  assert.equal(fileSystemPath("/home/eolu", "/Documents/note.txt"), "/home/eolu/Documents/note.txt");
  assert.equal(fileSystemPath("/home/eolu/", "/Documents"), "/home/eolu/Documents");
  assert.equal(fileSystemPath("/", "/etc/hosts"), "/etc/hosts");
  assert.equal(fileSystemPath("/home/eolu", "/"), "/home/eolu");
});

test("joins Windows roots with backslashes", () => {
  assert.equal(fileSystemPath("C:\\Users\\eolu", "/Documents/note.txt"), "C:\\Users\\eolu\\Documents\\note.txt");
  assert.equal(fileSystemPath("C:\\", "/Documents"), "C:\\Documents");
  assert.equal(fileSystemPath("C:/Users/eolu", "/Documents/note.txt"), "C:\\Users\\eolu\\Documents\\note.txt");
  assert.equal(fileSystemPath("\\\\server\\share", "/Documents"), "\\\\server\\share\\Documents");
});

test("handles empty inputs", () => {
  assert.equal(fileSystemPath("", "/note.txt"), "/note.txt");
  assert.equal(fileSystemPath("/home/eolu", ""), "/home/eolu");
});
