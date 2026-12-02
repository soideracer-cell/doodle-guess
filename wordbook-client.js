globalThis.bindDoodleWordbooks = function bindDoodleWordbooks(play, onOptionsChanged) {
  const byId = id => document.getElementById(id);
  const dialog = byId('wordbooks-dialog');
  const picker = byId('wordbook-pick');
  const bookName = byId('wordbook-name');
  const filter = byId('wordbook-filter');
  const count = byId('wordbook-count');
  const entries = byId('wordbook-entries');
  const form = byId('wordbook-entry');
  const status = byId('wordbook-status');
  const bulkPaste = byId('wordbook-bulk');
  const bulkText = byId('wordbook-bulk-text');
  const bulkStatus = byId('wordbook-bulk-status');
  const addBulkWords = byId('add-bulk-words');
  const wordbookLimit = 1500;
  const theme = byId('theme');
  const secondary = byId('secondary-theme');
  const saveButton = byId('save-wordbook');
  const reloadButton = byId('reload-wordbooks');
  const localStatus = byId('local-wordbooks-status');
  const removeBook = byId('delete-wordbook');
  const removeWord = byId('delete-word');
  const openBooks = byId('open-wordbooks');
  const isCustomBook = id => /^[\da-f-]{36}$/u.test(id);
  let catalog;
  let available;
  let currentMatch;
  let optionsKey;
  let draft;
  let draftRevision;
  let entriesChanged = false;
  let selected = -1;

  function sync(match) {
    currentMatch = match;
    if (!available) return;
    const books = available.books;
    const activeBooks = match?.state === 'playing'
      ? [match.theme, match.secondaryTheme].filter(id => id && id !== 'mixed' && !books.some(book => book.id === id)) : [];
    const key = JSON.stringify([books.map(({ id, name }) => [id, name]), activeBooks]);
    if (key === optionsKey) return;
    optionsKey = key;
    const previous = theme.value;
    const previousSecondary = secondary.value;
    const entries = [new Option('综合', 'mixed')];
    for (const [label, custom] of [['内置词本', false], ['自建词本', true]]) {
      const group = document.createElement('optgroup');
      group.label = label;
      for (const book of books) if (isCustomBook(book.id) === custom) group.append(new Option(book.name, book.id));
      if (group.children.length) entries.push(group);
    }
    for (const id of activeBooks) entries.push(new Option('本场原词本', id));
    secondary.replaceChildren(new Option('不轮换', ''), ...entries.map(option => option.cloneNode(true)));
    theme.replaceChildren(...entries);
    theme.value = [...theme.options].some(option => option.value === previous) ? previous : 'mixed';
    secondary.value = [...secondary.options].some(option => option.value === previousSecondary) ? previousSecondary : '';
  }

  function updateCatalog({ revision, books }) {
    if (available && revision < available.revision) return;
    available = { revision, books: books.map(({ id, name }) => ({ id, name })) };
    const previous = optionsKey;
    sync(currentMatch);
    if (previous !== optionsKey) onOptionsChanged();
  }

  async function refresh() {
    updateCatalog(await play('wordbooks', { operation: 'catalog' }));
  }

  function listWords() {
    const terms = filter.value.trim().toLowerCase().split(/\s+/u);
    const matches = draft.entries.flatMap((word, index) => {
      const search = [word.answer, ...word.aliases, word.category, word.hint].join(' ').toLowerCase();
      return terms.every(term => search.includes(term)) ? [new Option(word.answer, index)] : [];
    });
    entries.replaceChildren(...matches);
    entries.value = String(selected);
    count.textContent = '显示 ' + matches.length + ' / ' + draft.entries.length + ' 条';
  }

  function chooseWord(index = -1) {
    selected = index;
    const word = draft.entries[index];
    form.elements.answer.value = word?.answer ?? '';
    form.elements.aliases.value = word?.aliases.join('，') ?? '';
    form.elements.hint.value = word?.hint ?? '';
    form.elements.category.value = word?.category ?? '';
    removeWord.disabled = !word;
    entries.value = String(selected);
  }

  function edit(book) {
    draft = structuredClone(book ?? { name: '', entries: [] });
    draftRevision = catalog.revision;
    entriesChanged = false;
    bookName.value = draft.name;
    filter.value = bulkText.value = bulkStatus.textContent = '';
    bulkPaste.open = false;
    picker.replaceChildren(new Option('未保存的新词本', ''), ...catalog.books.map(item => new Option(item.name, item.id)));
    picker.value = draft.id ?? '';
    removeBook.disabled = !draft.id || !isCustomBook(draft.id);
    chooseWord();
    listWords();
    status.textContent = '保存后，下一场可使用更新的词本。';
  }

  function readWord() {
    const { answer, aliases, category, hint } = Object.fromEntries(new FormData(form));
    return { answer: answer.trim(), category: category.trim(), hint: hint.trim(),
      aliases: aliases.split(/[,，、]/u).map(word => word.trim()).filter(Boolean) };
  }

  function wordChanged(word) {
    const stored = draft.entries[selected];
    return word.answer !== (stored?.answer ?? '') || word.category !== (stored?.category ?? '')
      || word.hint !== (stored?.hint ?? '') || word.aliases.join('，') !== (stored?.aliases.join('，') ?? '');
  }

  function hasChanges() {
    return draft && (entriesChanged || bulkText.value.trim() || bookName.value.trim() !== draft.name || wordChanged(readWord()));
  }

  function mayReplaceDraft() {
    if (!hasChanges() || confirm('放弃这个词本的未保存改动？')) return true;
    picker.value = draft.id ?? '';
    return false;
  }

  function switchBook(book) {
    if (!mayReplaceDraft()) return false;
    edit(book);
    return true;
  }

  async function loadBook(id, fallback = false) {
    const snapshot = await play('wordbooks', { operation: 'open', id, fallback });
    catalog = snapshot;
    edit(snapshot.book);
    updateCatalog(snapshot);
  }

  function applyWord() {
    const word = readWord();
    if (!wordChanged(word)) return true;
    if (!form.reportValidity()) return false;
    const index = selected < 0 ? draft.entries.length : selected;
    draft.entries[index] = { ...draft.entries[index], ...word };
    entriesChanged = true;
    chooseWord(index);
    listWords();
    status.textContent = '词条已放入草稿，请保存整本。';
    return true;
  }

  addBulkWords.addEventListener('click', async () => {
    const input = bulkText.value;
    const editing = draft;
    if (!editing || !input.trim()) {
      bulkStatus.textContent = '请先粘贴词条，每行一个。';
      return;
    }
    if (input.length > wordbookLimit * 62) {
      bulkStatus.textContent = '粘贴内容太长，请分批录入。';
      return;
    }
    addBulkWords.disabled = true;
    try {
      const { normalizeAnswer } = await import('./normalize-answer.js');
      if (draft !== editing || bulkText.value !== input || !applyWord()) return;
      const seen = new Set(draft.entries.flatMap(({ answer, aliases }) => [answer, ...aliases].map(normalizeAnswer)));
      const added = [];
      let duplicates = 0;
      const lines = input.split(/\r?\n/u);
      for (const [index, line] of lines.entries()) {
        if (!line.trim()) continue;
        const answer = normalizeAnswer(line);
        if (!answer || answer.length > 60) {
          bulkStatus.textContent = '第 ' + (index + 1) + ' 行需要 1 至 60 个字。';
          return;
        }
        if (seen.has(answer)) {
          duplicates++;
          continue;
        }
        seen.add(answer);
        added.push({ answer, aliases: [], category: '', hint: '' });
      }
      if (draft.entries.length + added.length > wordbookLimit) {
        bulkStatus.textContent = '每本最多 ' + wordbookLimit + ' 条，目前还可加入 ' + (wordbookLimit - draft.entries.length) + ' 条。';
        return;
      }
      draft.entries.push(...added);
      if (added.length) {
        entriesChanged = true;
        filter.value = '';
        chooseWord(draft.entries.length - added.length);
        listWords();
      }
      bulkText.value = '';
      bulkStatus.textContent = '已加入 ' + added.length + ' 条，跳过 ' + duplicates + ' 条重复答案或别名。';
      if (added.length) status.textContent = '词条已放入草稿，请保存整本。';
    } catch {
      bulkStatus.textContent = '无法批量添加，请重试。';
    } finally {
      addBulkWords.disabled = false;
    }
  });

  function confirmPasteApplied() {
    if (!bulkText.value.trim()) return true;
    bulkPaste.open = true;
    bulkStatus.textContent = '请先把粘贴的内容加入草稿，或清空粘贴框。';
    bulkText.focus();
    return false;
  }

  async function persist(remove = false) {
    if (!draft || saveButton.disabled || (!remove && (!confirmPasteApplied() || !applyWord()))) return;
    saveButton.disabled = true;
    dialog.inert = true;
    try {
      catalog = await play('wordbooks', {
        operation: 'save', revision: draftRevision, id: draft.id, remove, editorView: true,
        book: { name: bookName.value.trim(), entries: draft.entries },
      });
      edit(catalog.book);
      updateCatalog(catalog);
      status.textContent = remove ? '词本已删除。' : '整本已保存。';
    } catch (error) {
      status.textContent = error.message;
    } finally {
      dialog.inert = false;
      saveButton.disabled = false;
    }
  }

  reloadButton.addEventListener('click', async () => {
    reloadButton.disabled = true;
    try {
      updateCatalog(await play('wordbooks', { operation: 'reload', onlyNames: true }));
      localStatus.textContent = '已重读词库，下一场可用。';
    } catch (error) {
      localStatus.textContent = error.message;
    } finally {
      reloadButton.disabled = false;
    }
  });

  openBooks.addEventListener('click', async () => {
    openBooks.disabled = true;
    try {
      if (!hasChanges()) await loadBook(theme.value, true);
      dialog.showModal();
    } catch (error) {
      if (!dialog.open) dialog.showModal();
      status.textContent = error.message;
    } finally {
      openBooks.disabled = false;
    }
  });
  byId('close-wordbooks').addEventListener('click', () => dialog.close());
  picker.addEventListener('change', async () => {
    if (!catalog || !mayReplaceDraft()) return;
    if (!picker.value) {
      edit();
      return;
    }
    dialog.inert = true;
    try {
      await loadBook(picker.value);
    } catch (error) {
      picker.value = draft?.id ?? '';
      status.textContent = error.message;
    } finally {
      dialog.inert = false;
    }
  });
  byId('new-wordbook').addEventListener('click', () => { if (catalog) switchBook(); });
  filter.addEventListener('input', () => { if (draft) listWords(); });
  entries.addEventListener('change', () => {
    const index = Number(entries.value);
    if (applyWord()) chooseWord(index);
    else entries.value = String(selected);
  });
  byId('new-word').addEventListener('click', () => { if (draft && applyWord()) chooseWord(); });
  removeWord.addEventListener('click', () => {
    if (selected < 0) return;
    draft.entries.splice(selected, 1);
    entriesChanged = true;
    chooseWord();
    listWords();
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (draft) applyWord();
  });
  saveButton.addEventListener('click', () => void persist());
  removeBook.addEventListener('click', () => {
    if (draft?.id && confirm('删除当前自建词本？')) void persist(true);
  });
  byId('import-wordbook').addEventListener('change', async event => {
    const file = event.target.files[0];
    if (!file) return;
    try {
      if (file.size > 3 * 1024 * 1024) throw new Error();
      const { name, entries: imported } = JSON.parse((await file.text()).replace(/^\uFEFF/u, ''));
      if (typeof name !== 'string' || !Array.isArray(imported)
        || imported.some(word => typeof word?.answer !== 'string' || !Array.isArray(word.aliases)
          || word.aliases.some(alias => typeof alias !== 'string'))) throw new Error();
      if (!switchBook({ name, entries: imported })) return;
      entriesChanged = true;
      status.textContent = '已导入草稿。请核对并保存整本。';
    } catch {
      status.textContent = '无法读取词本，请选择有效的 JSON 导出文件。';
    } finally {
      event.target.value = '';
    }
  });
  byId('export-wordbook').addEventListener('click', () => {
    if (!draft || !confirmPasteApplied() || !applyWord()) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify({ name: bookName.value.trim(), entries: draft.entries }, null, 2)],
      { type: 'application/json;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = (bookName.value.trim() || '词本') + '.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  return { refresh, sync };
};
