/**
 * @typedef {object} ReleaseEntry
 * @property {string} dir
 * @property {string} name
 * @property {string} version
 */

function parseReleaseList(text) {
  const entries = [];

  for (const line of text.split("\n")) {
    if (line === "") {
      continue;
    }

    const [dir = "", name = "", version = ""] = line.split("\t");

    if (name === "") {
      continue;
    }

    entries.push({
      dir,
      name,
      version,
    });
  }

  return entries;
}

export { parseReleaseList };
