import { randomUUID } from 'node:crypto';
import { link, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { normalizeAnswer, phraseThemes, questionPools, standaloneThemes } from './prompts.js';

const builtInNames = {
  daily: '生活用品', nature: '自然与动物', music: '乐器', food: '美食', travel: '交通与载具',
  places: '建筑与场所', sports: '运动', idioms: '成语', scenes: '场景挑战', actions: '生活动作', 'odd-relay': '荒诞接龙', professions: '职业现场', seasons: '四季节庆', partners: '双人互动', 'small-things': '身边小物',
};

function error(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function bookFrom(input) {
  const name = typeof input?.name === 'string' ? input.name.trim() : '';
  if (!name || name.length > 30 || name === '综合') throw error('词本名称需要 1 至 30 个字，且不能叫「综合」。');
  if (!Array.isArray(input.entries) || !input.entries.length || input.entries.length > 1500) {
    throw error('每本词本需要 1 至 1500 条词。');
  }
  const seen = new Set();
  const entries = input.entries.map((entry, index) => {
    const answer = typeof entry?.answer === 'string' ? normalizeAnswer(entry.answer) : '';
    const aliases = entry?.aliases ?? [];
    const hint = typeof entry?.hint === 'string' ? entry.hint.trim() : '';
    const category = typeof entry?.category === 'string' ? entry.category.trim() : '';
    if (!answer || answer.length > 60 || !Array.isArray(aliases) || aliases.length > 12 || hint.length > 60 || category.length > 30) {
      throw error('第 ' + (index + 1) + ' 条格式无效，请检查标准答案、别名和提示。');
    }
    const words = [answer, ...aliases.map(word => typeof word === 'string' ? normalizeAnswer(word) : '')];
    for (const word of words) {
      if (!word || word.length > 60 || seen.has(word)) throw error('重复或无效的词条／别名「' + word + '」。');
      seen.add(word);
    }
    return { answer, aliases: words.slice(1), hint, category };
  });
  return { name, entries };
}

function builtInBook(id, name) {
  return { id, name, entries: questionPools.get(id).map(({ answer, aliases, category, subcategory }) => ({
    answer, aliases: [...aliases], category, hint: subcategory,
  })) };
}

function builtIns() {
  return Object.entries(builtInNames).map(([id, name]) => builtInBook(id, name));
}

function parseWordbooks(raw) {
  const saved = JSON.parse(raw.replace(/^\uFEFF/u, ''));
  if (!Number.isSafeInteger(saved?.revision) || !Array.isArray(saved?.books)) throw error('词本文件损坏。');
  const ids = new Set();
  const names = new Set();
  const books = saved.books.map(book => {
    if (typeof book?.id !== 'string' || book.id === 'mixed' || ids.has(book.id)) throw error('词本编号重复或无效。');
    const validated = bookFrom(book);
    if (names.has(validated.name)) throw error('词本名称重复。');
    ids.add(book.id);
    names.add(validated.name);
    return { id: book.id, ...validated };
  });
  for (const id of [...phraseThemes, 'small-things']) {
    if (!ids.has(id) && !names.has(builtInNames[id])) books.push(builtInBook(id, builtInNames[id]));
  }
  return { revision: saved.revision, books };
}

export async function openWordbooks(directory) {
  const file = join(directory, 'wordbooks.json');
  async function persist(next, create = false) {
    await mkdir(directory, { recursive: true });
    const temporary = file + '.' + randomUUID() + '.tmp';
    const raw = JSON.stringify(next, null, 2) + '\n';
    try {
      await writeFile(temporary, raw, { flag: 'wx' });
      if (create) await link(temporary, file);
      else await rename(temporary, file);
      return raw;
    } finally {
      await unlink(temporary).catch(failure => { if (failure.code !== 'ENOENT') throw failure; });
    }
  }

  let state;
  let diskText;
  try {
    diskText = await readFile(file, 'utf8');
    state = parseWordbooks(diskText);
  } catch (failure) {
    if (failure.code !== 'ENOENT') throw new Error('无法读取词本数据，请检查 data/wordbooks.json。', { cause: failure });
    state = { revision: 0, books: builtIns() };
    try {
      diskText = await persist(state, true);
    } catch (failure) {
      if (failure.code === 'EEXIST') return openWordbooks(directory);
      throw failure;
    }
  }
  let writes = Promise.resolve();
  const pools = new Map();

  async function readLatest() {
    try {
      const raw = await readFile(file, 'utf8');
      if (raw === diskText) return state;
      const updated = parseWordbooks(raw);
      state = { revision: Math.max(state.revision + 1, updated.revision), books: updated.books };
      diskText = raw;
      pools.clear();
      return state;
    } catch {
      throw error('无法重读 data/wordbooks.json，请检查文件是否存在以及 JSON 格式。', 409);
    }
  }

  function reload() {
    const operation = writes.then(readLatest);
    writes = operation.catch(() => {});
    return operation;
  }

  function save({ revision, id, book, remove, editorView: compact }) {
    const operation = writes.then(async () => {
      await readLatest();
      if (revision !== state.revision) throw error('词本已在别处更新，请重新打开后再保存。', 409);
      const current = id && state.books.find(entry => entry.id === id);
      if (id && !current) throw error('词本不存在，请刷新后重试。', 404);
      const books = [...state.books];
      if (remove === true) {
        if (!current || Object.hasOwn(builtInNames, id)) throw error('只能删除自建词本。');
        books.splice(books.indexOf(current), 1);
      } else {
        if (!current && books.length >= 40) throw error('词本最多保存 40 本。');
        const entry = { id: current?.id ?? randomUUID(), ...bookFrom(book) };
        if (books.some(other => other !== current && other.name === entry.name)) throw error('已经有一本同名词本。');
        if (current) books[books.indexOf(current)] = entry;
        else books.push(entry);
        id = entry.id;
      }
      const next = { revision: state.revision + 1, books };
      diskText = await persist(next);
      state = next;
      pools.clear();
      return { ...(compact === true ? editorView(remove === true ? undefined : id, false) : state), savedId: id };
    });
    writes = operation.catch(() => {});
    return operation;
  }

  function pool(theme) {
    if (pools.has(theme)) return pools.get(theme);
    const books = theme === 'mixed' ? state.books.filter(book => !standaloneThemes.includes(book.id)) : state.books.filter(book => book.id === theme);
    if (!books.length) return null;
    const questions = books.flatMap(book => book.entries.map(({ answer, aliases, hint, category }) => ({
      theme: book.id, answer, aliases, category: category || book.name, subcategory: hint,
    })));
    pools.set(theme, questions);
    return questions;
  }

  function list(onlyNames = false) {
    if (!onlyNames) return state;
    return { revision: state.revision, books: state.books.map(({ id, name }) => ({ id, name })) };
  }

  function editorView(id, fallback) {
    const book = state.books.find(entry => entry.id === id);
    if (id !== undefined && !book && !fallback) throw error('词本不存在，请刷新后重试。', 404);
    return { ...list(true), book: book ?? (fallback ? state.books[0] : undefined) };
  }

  return { list, reload, save, pool, editorView };
}
