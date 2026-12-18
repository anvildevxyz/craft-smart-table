(function () {
  // Craft 6's CP keeps `window` across Inertia navigations. Document-level
  // listeners must register once; per-table setup must re-run for new DOM.
  // Drop the pre-SPA guard so a refreshed asset can still bind after an
  // older copy of this file already ran in the same window.
  delete window.__smartTableInitialized;
  const listenersBound = !!window.__smartTableListenersBound;
  window.__smartTableListenersBound = true;

  // Craft 6: register the Vue twin of RawHtmlControl so <craft-table-ui>
  // can mount it. Relation-source settings no longer use this (Choice does),
  // but any remaining raw-html column still needs a registered component.
  if (!window.__smartTableRawHtmlRegistered && typeof window.Cp?.booting === 'function') {
    window.__smartTableRawHtmlRegistered = true;
    window.Cp.booting((app) => {
      app.$components.register('smart-table:raw-html', {
        props: {
          control: {type: Object, required: true},
          value: {default: null},
          editable: {type: Boolean, default: true},
        },
        emits: ['update:value', 'change'],
        computed: {
          html() {
            return typeof this.value === 'string' ? this.value : '';
          },
        },
        template: '<div class="smart-table-raw-html" v-html="html"></div>',
      });
    });
  }

  const DEFAULT_TOOLBAR_ITEMS = ['bold', 'italic', 'link', 'bulletedList'];
  // Craft 6 still ships a Craft.EditableTable global in some builds, but the
  // live grid is <craft-table-ui> (no Garnish widget on the <table>). Detect
  // the real runtime, not just the class's existence.
  function isCraftTableUi(tableOrRoot) {
    return !!tableOrRoot?.closest?.('craft-table-ui') || tableOrRoot?.tagName === 'CRAFT-TABLE-UI';
  }

  function craftTableUiEl(from) {
    return from?.closest?.('craft-table-ui') || (from?.tagName === 'CRAFT-TABLE-UI' ? from : null);
  }

  function nameToPath(name) {
    return String(name || '')
      .replaceAll(']', '')
      .split('[')
      .filter(Boolean);
  }

  function findUiRendererApi(vnode, depth = 0) {
    if (!vnode || depth > 12) {
      return null;
    }
    const component = vnode.component;
    if (component?.exposed?.currentValues && component?.exposed?.setValue) {
      return component.exposed;
    }
    if (component?.subTree) {
      const nested = findUiRendererApi(component.subTree, depth + 1);
      if (nested) {
        return nested;
      }
    }
    const children = vnode.children;
    if (Array.isArray(children)) {
      for (const child of children) {
        const nested = findUiRendererApi(child, depth + 1);
        if (nested) {
          return nested;
        }
      }
    } else if (children?.component) {
      return findUiRendererApi(children, depth + 1);
    }
    return null;
  }

  function uiApiFor(from) {
    const root = craftTableUiEl(from);
    return root ? findUiRendererApi(root._vnode) : null;
  }

  function tableValuePath(root) {
    return nameToPath(root.getAttribute('name'));
  }

  function readTableValue(api, path) {
    const result = api.readValue(path);
    return result && typeof result === 'object' && 'value' in result ? structuredClone(result.value) : structuredClone(result);
  }

  function nextKeyedRowId(tableValue) {
    let max = 0;
    for (const key of Object.keys(tableValue || {})) {
      const match = /^new(\d+)$/.exec(key);
      if (match) {
        max = Math.max(max, Number(match[1]));
      }
    }
    return `new${max + 1}`;
  }

  function emptyRowFrom(sample) {
    const row = {};
    for (const [key, value] of Object.entries(sample || {})) {
      if (key === '_isHeader' || key === 'isHeader') {
        row[key] = typeof value === 'boolean' ? false : '';
      } else if (key === '_rowClass' || key === 'rowClass') {
        row[key] = '';
      } else if (Array.isArray(value)) {
        row[key] = [];
      } else if (typeof value === 'boolean') {
        row[key] = false;
      } else {
        row[key] = '';
      }
    }
    return row;
  }

  function rowKeyForTr(tr, tableValue) {
    const named = tr.querySelector('input[name], textarea[name], select[name]');
    if (named?.name) {
      const parts = nameToPath(named.name);
      // fields[handle][rowKey][col] → rowKey is at path index length-2 when col present
      if (parts.length >= 2) {
        const maybeKey = parts[parts.length - 2];
        if (tableValue && Object.prototype.hasOwnProperty.call(tableValue, maybeKey)) {
          return maybeKey;
        }
        // hidden-only row: fields[handle][rowKey][_rowClass]
        if (parts.length >= 3) {
          const key = parts[parts.length - 2];
          if (tableValue && Object.prototype.hasOwnProperty.call(tableValue, key)) {
            return key;
          }
        }
      }
    }
    // Fall back to positional match against current tbody order.
    const rows = dataRows(tr.closest('table'));
    const index = rows.indexOf(tr);
    return Object.keys(tableValue || {})[index] ?? null;
  }

  function isActionCell(td) {
    return !!td && (td.classList.contains('action') || td.classList.contains('row-actions'));
  }

  function readJsonScript(root, selector, fallback) {
    const script = root?.querySelector(selector);
    if (!script) {
      return fallback;
    }
    try {
      return JSON.parse(script.textContent);
    } catch (e) {
      if (!(e instanceof SyntaxError)) {
        throw e;
      }
      return fallback;
    }
  }

  function jqueryData(el, key) {
    return window.jQuery && el ? window.jQuery(el).data(key) : undefined;
  }

  function waitFor(getValue, {attempts, intervalMs, isAlive}, onReady, onGiveUp) {
    const value = getValue();
    if (value) {
      onReady(value);
      return;
    }
    if (attempts > 0 && isAlive()) {
      setTimeout(() => waitFor(getValue, {attempts: attempts - 1, intervalMs, isAlive}, onReady, onGiveUp), intervalMs);
      return;
    }
    onGiveUp?.();
  }

  function readToolbarConfig(td) {
    return readJsonScript(td.closest('.smarttable-scroll'), '[data-smarttable-toolbar]', DEFAULT_TOOLBAR_ITEMS);
  }

  let ckeditorModulesPromise = null;
  function loadCkeditorModules() {
    if (!ckeditorModulesPromise) {
      ckeditorModulesPromise = Promise.all([
        import('@craftcms/ckeditor'),
        import('ckeditor5'),
      ]).then(([craftcms, ckeditor5]) => ({
        create: craftcms.create,
        plugins: [
          ckeditor5.Essentials,
          ckeditor5.Paragraph,
          ckeditor5.Clipboard,
          ckeditor5.SelectAll,
          ckeditor5.Bold,
          ckeditor5.Italic,
          ckeditor5.Underline,
          ckeditor5.Strikethrough,
          ckeditor5.Subscript,
          ckeditor5.Superscript,
          ckeditor5.RemoveFormat,
          ckeditor5.AutoLink,
          ckeditor5.LinkEditing,
          ckeditor5.LinkImage,
          craftcms.CraftLink,
          ckeditor5.List,
          ckeditor5.ListProperties,
          ckeditor5.TodoList,
          ckeditor5.BlockQuote,
          ckeditor5.Code,
          ckeditor5.CodeBlock,
          ckeditor5.HorizontalLine,
        ],
      }));
    }
    return ckeditorModulesPromise;
  }

  let active = null;

  function hideTextarea(textarea, hide) {
    textarea.hidden = hide;
    textarea.style.display = hide ? 'none' : '';
  }

  function refreshPreview(td, value) {
    let preview = td.querySelector('.editable-table-preview');
    if (!value) {
      if (preview) {
        preview.remove();
      }
      return;
    }
    if (!preview) {
      preview = document.createElement('div');
      preview.className = 'editable-table-preview';
      preview.setAttribute('aria-hidden', 'true');
      td.insertBefore(preview, td.firstChild);
    }
    preview.innerHTML = value;
  }

  function syncCellFocusability(td) {
    if (!td.classList.contains('richtext-cell')) {
      return;
    }
    const textarea = td.querySelector('textarea');
    const hasOwnFocusTarget = td.classList.contains('smarttable-active') || (textarea && !textarea.hidden);
    if (hasOwnFocusTarget || textarea?.disabled) {
      td.removeAttribute('tabindex');
    } else {
      td.setAttribute('tabindex', '0');
    }
  }

  function syncRichTextDisplay(td) {
    const textarea = td.querySelector('textarea');
    if (textarea) {
      hideTextarea(textarea, !!textarea.value);
      refreshPreview(td, textarea.value);
    }
    syncCellFocusability(td);
  }

  function closeEditor(cell, {save = true, restoreFocus = false} = {}) {
    if (!cell) {
      return;
    }
    active = null;
    if (save) {
      cell.textarea.value = cell.editor.getData();
    }
    cell.td.classList.remove('smarttable-active');
    refreshPreview(cell.td, cell.textarea.value);
    cell.editor.destroy().then(() => {
      cell.div.remove();
      hideTextarea(cell.textarea, !!cell.textarea.value);
      syncCellFocusability(cell.td);
      if (restoreFocus) {
        focusCell(cell.td);
      }
    });
  }

  function activate(td) {
    if (active) {
      closeEditor(active);
    }

    const textarea = td.querySelector('textarea');
    if (!textarea) {
      return;
    }

    hideTextarea(textarea, true);
    td.querySelector('.editable-table-preview')?.remove();
    const div = document.createElement('div');
    td.appendChild(div);
    td.classList.add('smarttable-active');
    syncCellFocusability(td);

    loadCkeditorModules()
      .then(({create, plugins}) => create(div, {plugins, toolbar: {items: readToolbarConfig(td)}}))
      .then((editor) => {
        editor.setData(textarea.value);
        const cell = {td, textarea, div, editor};
        active = cell;
        editor.editing.view.focus();

        editor.ui.focusTracker.on('change:isFocused', (evt, name, isFocused) => {
          if (!isFocused && active === cell) {
            closeEditor(cell);
          }
        });
      });
  }

  if (!listenersBound) {
    document.addEventListener('click', (event) => {
      const td = event.target.closest('.richtext-cell');
      if (!td || td.classList.contains('smarttable-active')) {
        return;
      }
      if (td.querySelector('textarea')?.disabled) {
        return;
      }
      activate(td);
    });

    document.addEventListener(
      'submit',
      () => {
        if (active) {
          closeEditor(active);
        }
      },
      true
    );
  }

  document.querySelectorAll('.richtext-cell').forEach(syncRichTextDisplay);

  function dataRows(table) {
    return Array.from(
      table.querySelectorAll(':scope > tbody > tr[data-id], :scope > tbody > tr[data-row-id]')
    );
  }

  function navigableCells(tr) {
    return Array.from(tr.children).filter(
      (td) => td.tagName === 'TD' && !td.hidden && !isActionCell(td)
    );
  }

  function focusableControl(td) {
    const ckEditable = td.querySelector('.ck-editor__editable[contenteditable="true"]');
    if (ckEditable) {
      return ckEditable;
    }
    const candidates = td.querySelectorAll('textarea:not([hidden]), input:not([type=hidden]), select, button');
    for (const candidate of candidates) {
      if (!candidate.disabled) {
        return candidate;
      }
    }
    return null;
  }

  function focusCell(td) {
    (focusableControl(td) ?? td).focus();
  }

  function isOpenDatepickerInput(target) {
    return (
      target instanceof HTMLInputElement &&
      target.type === 'text' &&
      target.closest('.datewrapper') &&
      window.jQuery &&
      jQuery.datepicker &&
      jQuery.datepicker._datepickerShowing &&
      jQuery.datepicker._lastInput === target
    );
  }

  function caretAtEdge(input, edge) {
    const pos = edge === 'start' ? 0 : input.value.length;
    return input.selectionStart === pos && input.selectionEnd === pos;
  }

  function ckeditorSelectionAt(editor, edge) {
    const selection = editor.model.document.selection;
    if (!selection.isCollapsed) {
      return false;
    }
    const rootRange = editor.model.createRangeIn(editor.model.document.getRoot());
    const boundary = edge === 'start' ? rootRange.start : rootRange.end;
    return boundary.isTouching(selection.getFirstPosition());
  }

  function ckeditorHasOpenPanel(editor) {
    if (!editor.plugins.has('ContextualBalloon')) {
      return false;
    }
    return !!editor.plugins.get('ContextualBalloon').visibleView;
  }

  function arrowTakeover(target, key) {
    if (target instanceof HTMLSelectElement) {
      return false;
    }
    const isVertical = key === 'ArrowUp' || key === 'ArrowDown';
    if (isOpenDatepickerInput(target)) {
      return false;
    }
    const checksStart = key === 'ArrowUp' || key === 'ArrowLeft';
    if (active && active.td.contains(target)) {
      return checksStart ? ckeditorSelectionAt(active.editor, 'start') : ckeditorSelectionAt(active.editor, 'end');
    }
    const isTextEntry =
      target instanceof HTMLTextAreaElement ||
      (target instanceof HTMLInputElement && ['text', 'url', 'search', 'tel', 'password'].includes(target.type));
    if (isTextEntry) {
      if (isVertical) {
        return true;
      }
      return checksStart ? caretAtEdge(target, 'start') : caretAtEdge(target, 'end');
    }
    return true;
  }

  function moveFocus(table, currentTd, rowDelta, colDelta, wrap) {
    const rows = dataRows(table);
    const currentTr = currentTd.closest('tr');
    const rowIndex = rows.indexOf(currentTr);
    const cells = navigableCells(currentTr);
    const colIndex = cells.indexOf(currentTd);

    if (active) {
      closeEditor(active);
    }

    if (rowIndex === -1 || colIndex === -1) {
      return false;
    }

    let targetRow = rowIndex + rowDelta;
    let targetCol = colIndex + colDelta;
    const colCount = cells.length;

    if (wrap) {
      if (targetCol >= colCount) {
        targetCol = 0;
        targetRow += 1;
      } else if (targetCol < 0) {
        targetCol = colCount - 1;
        targetRow -= 1;
      }
    }

    if (targetRow < 0 || targetRow >= rows.length) {
      focusCell(currentTd);
      return false;
    }

    const targetTd = navigableCells(rows[targetRow])[targetCol];
    if (!targetTd) {
      focusCell(currentTd);
      return false;
    }

    focusCell(targetTd);
    return true;
  }

  function handleEscape(td) {
    if (!active || active.td !== td) {
      return;
    }
    if (ckeditorHasOpenPanel(active.editor)) {
      return;
    }
    closeEditor(active, {save: false, restoreFocus: true});
  }

  function handleEnter(event, td, table) {
    const target = event.target;
    if (target.tagName === 'BUTTON') {
      return;
    }
    if (isOpenDatepickerInput(target)) {
      return;
    }
    if (td.classList.contains('richtext-cell')) {
      if (td.classList.contains('smarttable-active')) {
        return;
      }
      if (td.querySelector('textarea')?.disabled) {
        return;
      }
      event.preventDefault();
      activate(td);
      return;
    }
    event.preventDefault();
    moveFocus(table, td, 1, 0, false);
  }

  if (!listenersBound) {
    document.addEventListener('keydown', (event) => {
      const table = event.target.closest('.smarttable-scroll table.editable');
      if (!table) {
        return;
      }
      const td = event.target.closest('td');
      if (!td || isActionCell(td) || !td.closest('tr[data-id], tr[data-row-id]')) {
        return;
      }

      if (event.key === 'Escape') {
        handleEscape(td);
        return;
      }

      const arrowDeltas = {
        ArrowUp: [-1, 0],
        ArrowDown: [1, 0],
        ArrowLeft: [0, -1],
        ArrowRight: [0, 1],
      };
      if (event.key in arrowDeltas) {
        if (!arrowTakeover(event.target, event.key)) {
          return;
        }
        event.preventDefault();
        const [rowDelta, colDelta] = arrowDeltas[event.key];
        moveFocus(table, td, rowDelta, colDelta, false);
        return;
      }

      if (event.key === 'Tab') {
        if (moveFocus(table, td, 0, event.shiftKey ? -1 : 1, true)) {
          event.preventDefault();
        }
        return;
      }

      if (event.key === 'Enter') {
        handleEnter(event, td, table);
      }
    });
  }

  function scanRelationsColumns(table) {
    const relations = [];

    table.querySelectorAll(':scope > thead th').forEach((th, index) => {
      const relationsMarker = th.querySelector('[data-smarttable-relations-col]');
      if (relationsMarker) {
        relations.push({
          index,
          colId: relationsMarker.getAttribute('data-smarttable-relations-col'),
          typeKey: relationsMarker.getAttribute('data-smarttable-relations-type'),
        });
      }
    });

    return relations;
  }

  function fillRelationsCell(table, td, rowId, colId, typeKey, elementIds = []) {
    const hidden = table.parentElement?.querySelector(':scope > input[type="hidden"]');
    const fieldHandle = hidden ? hidden.name : null;
    if (!fieldHandle || td.dataset.smarttableFilling) {
      return;
    }
    td.dataset.smarttableFilling = '1';
    const params = {inputId: table.id, fieldHandle, rowId, colId, typeKey};
    if (elementIds.length) {
      params.elementIds = elementIds;
    }
    Craft.sendActionRequest('GET', 'smart-table/default/relations-cell', {params}).then((response) => {
      td.innerHTML = response.data.fieldsHtml;
      Craft.appendHeadHtml(response.data.headHtml);
      Craft.appendBodyHtml(response.data.bodyHtml);
      delete td.dataset.smarttableFilling;
    }).catch(() => {
      delete td.dataset.smarttableFilling;
      Craft.cp.displayError();
    });
  }

  function selectedElementIdsFor(td) {
    const widget = jqueryData(td.querySelector('.elementselect'), 'elementSelect');
    return widget ? widget.getSelectedElementIds() : [];
  }

  function copyCellControls(sourceTd, newTd) {
    const sourceControls = sourceTd.querySelectorAll('input, textarea, select');
    const newControls = newTd.querySelectorAll('input, textarea, select');
    sourceControls.forEach((sourceEl, i) => {
      const newEl = newControls[i];
      if (!newEl) {
        return;
      }
      if (sourceEl.type === 'checkbox' || sourceEl.type === 'radio') {
        newEl.checked = sourceEl.checked;
        return;
      }
      newEl.value = sourceEl.value;
    });

    if (newTd.classList.contains('richtext-cell')) {
      syncRichTextDisplay(newTd);
    }
  }

  function duplicateRow(table, editableTable, sourceTr, relationsColumns) {
    if (!editableTable.canAddRow()) {
      editableTable.updateStatusMessage();
      return;
    }

    if (active && sourceTr.contains(active.td)) {
      closeEditor(active);
    }

    const rowId = editableTable.settings.rowIdPrefix + (editableTable.biggestId + 1);
    const $newTr = Craft.EditableTable.createRow(
      rowId,
      editableTable.columns,
      editableTable.baseName,
      {},
      editableTable.settings.allowReorder,
      editableTable.settings.allowDelete,
      editableTable.settings.staticRows,
      editableTable.settings.includeRowId
    );
    const newTr = $newTr[0];

    const relationsIndexes = new Set(relationsColumns.map(({index}) => index));
    Array.from(sourceTr.children).forEach((sourceTd, index) => {
      const newTd = newTr.children[index];
      if (!newTd || relationsIndexes.has(index)) {
        return;
      }
      copyCellControls(sourceTd, newTd);
    });

    $newTr.insertAfter(sourceTr);

    editableTable.biggestId++;
    editableTable.rowCount++;
    editableTable.sorter?.addItems($newTr);
    editableTable.createRowObj($newTr);
    editableTable.updateAllRows();
    editableTable.updateAddRowButton();

    copyHiddenHeaderState(sourceTr, newTr);

    relationsColumns.forEach(({index, colId, typeKey}) => {
      const sourceTd = sourceTr.children[index];
      const newTd = newTr.children[index];
      if (sourceTd && newTd) {
        fillRelationsCell(table, newTd, rowId, colId, typeKey, selectedElementIdsFor(sourceTd));
      }
    });

    editableTable.settings.onAddRow($newTr);
    editableTable.trigger('addRow', {$tr: $newTr});
  }

  function copyHiddenHeaderState(sourceTr, newTr) {
    const source = sourceTr.querySelector(':scope > input[type="hidden"][name*="[_isHeader]"]');
    if (!source) {
      return;
    }
    const dest = headerControl(newTr);
    if (dest) {
      dest.value = source.value;
    }
  }

  function fillEmptyRelationsCells(table, rows, relationsColumns) {
    rows.forEach((tr) => {
      relationsColumns.forEach(({index, colId, typeKey}) => {
        const td = tr.children[index];
        if (td && !td.querySelector('.elementselect') && !td.dataset.smarttableFilling) {
          fillRelationsCell(table, td, tr.dataset.id, colId, typeKey);
        }
      });
    });
  }

  function createHiddenHeaderInput(tr) {
    const named = tr.querySelector(':scope > input[type="hidden"][name*="[_rowClass]"]')
      || tr.querySelector('input[name], textarea[name], select[name]');
    if (!named) {
      return null;
    }
    const input = document.createElement('input');
    input.type = 'hidden';
    input.name = named.name.replace(/\[[^\]]+\]$/, '[_isHeader]');
    input.value = '';
    tr.appendChild(input);
    return input;
  }

  function headerControl(tr) {
    return tr.querySelector(':scope > input[type="hidden"][name*="[_isHeader]"]')
      || createHiddenHeaderInput(tr);
  }

  function isHeaderOn(control) {
    return control.value === '1';
  }

  function toggleHeaderControl(control) {
    control.value = isHeaderOn(control) ? '' : '1';
  }

  function applyRowStyling(rows) {
    rows.forEach((tr) => {
      const control = headerControl(tr);
      tr.classList.toggle('smarttable-header-row', !!(control && isHeaderOn(control)));
    });
  }

  function rowActionTrigger(tr) {
    return tr.querySelector('td.action [data-disclosure-trigger]');
  }

  function withRowDisclosureMenu(tr, onReady) {
    waitFor(
      () => jqueryData(rowActionTrigger(tr), 'disclosureMenu'),
      {attempts: 20, intervalMs: 100, isAlive: () => document.body.contains(tr)},
      onReady
    );
  }

  function addPaddedMenuGroup(menu) {
    const group = menu.addGroup(null, true);
    group.classList.add('padded');
    return group;
  }

  function addHeaderRowAction(tr) {
    const control = headerControl(tr);
    if (!control) {
      return;
    }
    withRowDisclosureMenu(tr, (actionDisclosure) => {
      const group = addPaddedMenuGroup(actionDisclosure);
      const item = actionDisclosure.addItem(
        {
          label: 'Header row',
          selected: isHeaderOn(control),
          attributes: {'aria-pressed': isHeaderOn(control) ? 'true' : 'false'},
          onActivate: () => {
            toggleHeaderControl(control);
            applyRowStyling([tr]);
          },
        },
        group
      );

      actionDisclosure.on('show', () => {
        const on = isHeaderOn(control);
        item.classList.toggle('sel', on);
        item.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
    });
  }

  function addDuplicateRowAction(tr, table, editableTable, relationsColumns) {
    withRowDisclosureMenu(tr, (actionDisclosure) => {
      const group = addPaddedMenuGroup(actionDisclosure);
      actionDisclosure.addItem(
        {
          label: 'Duplicate row',
          onActivate: () => duplicateRow(table, editableTable, tr, relationsColumns),
        },
        group
      );

      const triggerBtn = rowActionTrigger(tr);
      const keepEnabled = () => {
        if (triggerBtn.disabled) {
          triggerBtn.disabled = false;
          triggerBtn.classList.remove('disabled');
        }
      };
      keepEnabled();
      new MutationObserver(keepEnabled).observe(triggerBtn, {attributes: true, attributeFilter: ['disabled', 'class']});
    });
  }

  function duplicateRowCraftTableUi(root, table, sourceTr) {
    const api = uiApiFor(root);
    const path = tableValuePath(root);
    if (!api || !path.length) {
      return;
    }
    const tableValue = readTableValue(api, path) || {};
    const sourceKey = rowKeyForTr(sourceTr, tableValue);
    if (!sourceKey || !tableValue[sourceKey]) {
      return;
    }

    const maxRows = (() => {
      try {
        let found = null;
        const walk = (node) => {
          if (!node || found !== null) {
            return;
          }
          if (node.props && 'maxRows' in node.props && node.props.columns) {
            found = node.props.maxRows;
            return;
          }
          if (Array.isArray(node)) {
            node.forEach(walk);
            return;
          }
          if (typeof node === 'object') {
            Object.values(node).forEach(walk);
          }
        };
        walk(JSON.parse(root.dataset.payload || '{}'));
        return found;
      } catch (e) {
        return null;
      }
    })();
    if (maxRows && Object.keys(tableValue).length >= maxRows) {
      return;
    }

    const clone = structuredClone(tableValue[sourceKey]);
    // A list-valued table puts a row with a key it does not know (such as
    // `new1`) last, and cuts a longer plain list back to its old row count.
    // So add the copy as a new last row first, then write the rows again as
    // a list of the same length, with the copy directly below its source
    // row, the same as on Craft 5.
    if (Array.isArray(tableValue)) {
      const appended = Object.fromEntries(tableValue.map((row, index) => [String(index), row]));
      appended[nextKeyedRowId(appended)] = clone;
      api.setValue(path, appended);
      const rows = tableValue.slice();
      rows.splice(Number(sourceKey) + 1, 0, clone);
      setTimeout(() => api.setValue(path, rows), 0);
      return;
    }
    const newKey = nextKeyedRowId(tableValue);
    const rebuilt = {};
    for (const key of Object.keys(tableValue)) {
      rebuilt[key] = tableValue[key];
      if (key === sourceKey) {
        rebuilt[newKey] = clone;
      }
    }
    api.setValue(path, rebuilt);
  }

  function addDuplicateRowButtonCraftTableUi(root, table, tr) {
    const actions = tr.querySelector('td.row-actions .flex, td.row-actions');
    if (!actions || tr.querySelector('[data-smarttable-duplicate]')) {
      return;
    }
    const button = document.createElement('craft-button');
    button.setAttribute('type', 'button');
    button.setAttribute('icon', 'clone');
    button.setAttribute('variant', 'plain');
    button.setAttribute('size', 'small');
    button.setAttribute('aria-label', Craft.t('smart-table', 'Duplicate row'));
    button.setAttribute('data-smarttable-duplicate', '1');
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      duplicateRowCraftTableUi(root, table, tr);
    });
    const deleteBtn = actions.querySelector('craft-button[icon="trash"], craft-button[aria-label*="Delete"]');
    if (deleteBtn) {
      deleteBtn.before(button);
    } else {
      actions.appendChild(button);
    }
  }

  // Craft 6 has no Garnish row action menu to hang the Header row item on
  // (see addHeaderRowAction()), so the row gets a toggle button instead. It
  // writes the row's hidden _isHeader value through the table's own state.
  function addHeaderRowButtonCraftTableUi(root, table, tr) {
    const actions = tr.querySelector('td.row-actions .flex, td.row-actions');
    if (!actions || tr.querySelector('[data-smarttable-header-toggle]')) {
      return;
    }
    const button = document.createElement('craft-button');
    button.setAttribute('type', 'button');
    button.setAttribute('icon', 'heading');
    button.setAttribute('variant', 'plain');
    button.setAttribute('size', 'small');
    button.setAttribute('aria-label', Craft.t('smart-table', 'Header row'));
    button.setAttribute('aria-pressed', 'false');
    button.setAttribute('data-smarttable-header-toggle', '1');
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      toggleHeaderRowCraftTableUi(root, tr);
    });
    const duplicateBtn = actions.querySelector('[data-smarttable-duplicate]');
    const deleteBtn = actions.querySelector('craft-button[icon="trash"], craft-button[aria-label*="Delete"]');
    const before = duplicateBtn || deleteBtn;
    if (before) {
      before.before(button);
    } else {
      actions.appendChild(button);
    }
  }

  function toggleHeaderRowCraftTableUi(root, tr) {
    const api = uiApiFor(root);
    const path = tableValuePath(root);
    if (!api || !path.length) {
      return;
    }
    const tableValue = readTableValue(api, path) || {};
    const key = rowKeyForTr(tr, tableValue);
    if (key === null || !tableValue[key]) {
      return;
    }
    const on = tableValue[key]._isHeader === '1' || tableValue[key]._isHeader === true;
    tableValue[key]._isHeader = on ? '' : '1';
    api.setValue(path, tableValue);
    // The legacy wrapper keeps its own copy of the form values and updates
    // it only on a bubbling input event from a named control.
    setTimeout(() => {
      tr.querySelector('input[name$="[_isHeader]"]')?.dispatchEvent(new Event('input', {bubbles: true}));
      tr.classList.toggle('smarttable-header-row', !on);
      tr.querySelector('[data-smarttable-header-toggle]')?.setAttribute('aria-pressed', String(!on));
    }, 0);
  }

  // Craft 6: the element editor reads a legacy field's value from the named
  // form controls in its DOM (craft-legacy-html-control). The CKEditor cell
  // control only renders an unnamed source <textarea>, so without a name the
  // rich text cell is never posted, and every save clears it. Give that
  // textarea the cell's name and keep it in step with the editor's data.
  function controlPathToName(path) {
    return path.length ? path[0] + path.slice(1).map((part) => `[${part}]`).join('') : '';
  }

  function bindRichTextCellNames(tr) {
    tr.querySelectorAll('[data-ui-control-path]').forEach((field) => {
      const container = field.querySelector('.ckeditor-container');
      const source = container?.querySelector(':scope > textarea');
      if (!source) {
        return;
      }
      let path;
      try {
        path = JSON.parse(field.getAttribute('data-ui-control-path'));
      } catch (e) {
        return;
      }
      const name = Array.isArray(path) ? controlPathToName(path.map(String)) : '';
      if (name && source.name !== name) {
        source.name = name;
      }
      const editor = container.querySelector('.ck-editor__editable')?.ckeditorInstance;
      if (!editor || source.__smartTableEditor === editor) {
        return;
      }
      source.__smartTableEditor = editor;
      // The legacy wrapper restores named controls from its own copy of the
      // form values, and updates that copy only on a bubbling input event.
      const sync = () => {
        const data = editor.getData();
        if (source.value === data) {
          return;
        }
        source.value = data;
        source.dispatchEvent(new Event('input', {bubbles: true}));
      };
      if (!source.value) {
        source.value = editor.getData();
      }
      editor.model.document.on('change:data', sync);
    });
  }

  function initCraftTableUiValueGrid(root) {
    if (root.dataset.smarttableUiBound) {
      return;
    }

    const table = root.querySelector('table.editable') || root.querySelector('table');
    if (!table) {
      return;
    }
    root.dataset.smarttableUiBound = '1';

    const syncRows = () => {
      dataRows(table).forEach((tr) => {
        addDuplicateRowButtonCraftTableUi(root, table, tr);
        addHeaderRowButtonCraftTableUi(root, table, tr);
        bindRichTextCellNames(tr);
        // Header styling still uses the hidden _isHeader column value when present.
        const headerInput = tr.querySelector('[data-column="_isHeader"] input, input[name*="[_isHeader]"]');
        if (headerInput) {
          const isHeader = headerInput.value === '1' || headerInput.value === 'true';
          tr.classList.toggle('smarttable-header-row', isHeader);
          const toggle = tr.querySelector('[data-smarttable-header-toggle]');
          if (toggle && toggle.getAttribute('aria-pressed') !== String(isHeader)) {
            toggle.setAttribute('aria-pressed', String(isHeader));
          }
        }
      });
    };

    const start = () => {
      syncRows();
      const tbody = table.querySelector(':scope > tbody');
      if (tbody) {
        new MutationObserver(syncRows).observe(tbody, {childList: true, subtree: true});
      }
    };

    if (typeof root.ready?.then === 'function') {
      root.ready.then(start);
    } else {
      start();
    }
  }

  function bindValueGrids() {
    document.querySelectorAll('.smarttable-scroll craft-table-ui').forEach(initCraftTableUiValueGrid);

    document.querySelectorAll('.smarttable-scroll table.editable').forEach((table) => {
      if (isCraftTableUi(table) || table.dataset.smarttableLegacyBound) {
        return;
      }
      table.dataset.smarttableLegacyBound = '1';
      bindLegacyEditableTable(table);
    });
  }

  function bindLegacyEditableTable(table) {
    const relationsColumns = scanRelationsColumns(table);

    const refreshRows = (rows) => {
      if (relationsColumns.length) {
        fillEmptyRelationsCells(table, rows, relationsColumns);
      }
      applyRowStyling(rows);
    };

    const initialRows = dataRows(table);
    refreshRows(initialRows);
    initialRows.forEach((tr) => addHeaderRowAction(tr));

    waitFor(
      () => jqueryData(table, 'editable-table'),
      {attempts: 30, intervalMs: 50, isAlive: () => document.body.contains(table)},
      (editableTable) => {
        dataRows(table).forEach((tr) => addDuplicateRowAction(tr, table, editableTable, relationsColumns));
        editableTable.on('addRow', (event) => {
          const tr = event.$tr[0];
          refreshRows([tr]);
          addDuplicateRowAction(tr, table, editableTable, relationsColumns);
          addHeaderRowAction(tr);
        });
      },
      () => {
        const tbody = table.querySelector('tbody');
        if (tbody) {
          new MutationObserver(() => refreshRows(dataRows(table))).observe(tbody, {childList: true});
        }
      }
    );
  }

  function bindImports() {
    document.querySelectorAll('[data-smarttable-import]').forEach((control) => {
      // Import always POSTs then reloads — no EditableTable row rebuild. Works
      // the same on craft-table-ui; only bind the file input once per control.
      if (control.dataset.smarttableImportBound) {
        return;
      }
      const input = control.querySelector('input[type="file"]');
      const errorEl = control.querySelector('[data-smarttable-import-error]');
      if (!input || !errorEl) {
        return;
      }
      control.dataset.smarttableImportBound = '1';

      const showError = (message) => {
        errorEl.textContent = message;
        errorEl.hidden = !message;
      };

      const fail = (payload) => {
        showError((payload && payload.error) || Craft.t('app', 'A server error occurred.'));
        input.value = '';
      };

      input.addEventListener('change', () => {
        const file = input.files && input.files[0];
        if (!file) {
          return;
        }
        showError('');

        const formData = new FormData();
        formData.append('elementId', control.dataset.elementId);
        formData.append('fieldHandle', control.dataset.fieldHandle);
        formData.append('file', file);

        Craft.sendActionRequest('POST', 'smart-table/default/import', {data: formData})
          .then((response) => {
            if (response.data && response.data.success) {
              window.location.reload();
              return;
            }
            fail(response.data);
          })
          .catch((error) => {
            fail(error.response && error.response.data);
          });
      });
    });
  }

  function bindSettingsTables() {
    document.querySelectorAll('.smarttable-settings table.editable, .smarttable-settings craft-table-ui').forEach((root) => {
      if (root.dataset.smarttableSettingsBound) {
        return;
      }

      const table = root.tagName === 'CRAFT-TABLE-UI' ? root.querySelector('table') : root;
      if (!table) {
        return;
      }
      root.dataset.smarttableSettingsBound = '1';

      // Craft 6 Vue table: unhide conditional columns (CSS shows their content;
      // a mistaken collapse from older JS may still have left th[hidden]).
      if (isCraftTableUi(root) || isCraftTableUi(table)) {
        table.querySelectorAll('th.smarttable-conditional-cell, td.smarttable-conditional-cell').forEach((cell) => {
          cell.hidden = false;
          cell.style.removeProperty('display');
        });
        return;
      }

      const wrapper = table.closest('.smarttable-settings');
      const indices = scanSettingsColumns(table);
      if (indices.optionsIndex === null && indices.sourceIndex === null) {
        return;
      }
      const sourcesPayload = readSourcesPayload(table);
      const refreshRow = (tr) => updateSettingsRowVisibility(tr, indices, sourcesPayload);
      const refreshAll = () => {
        dataRows(table).forEach(refreshRow);
        updateColumnCollapse(table, indices, sourcesPayload);
        refreshOverflowState(table, wrapper);
      };

      refreshAll();

      table.addEventListener('change', (event) => {
        if (indices.typeIndex === null) {
          return;
        }
        const tr = event.target.closest('tr[data-id], tr[data-row-id]');
        const typeCell = tr ? tr.children[indices.typeIndex] : null;
        if (!typeCell || !typeCell.contains(event.target)) {
          return;
        }

        refreshRow(tr);
        if (indices.sourceIndex !== null) {
          const typeKey = event.target.value;
          if (isRelationsType(sourcesPayload, typeKey)) {
            const sourceTd = tr.children[indices.sourceIndex];
            if (sourceTd) {
              sourceTd.innerHTML = buildSourceChecklistHtml(tr.dataset.id || tr.dataset.rowId, typeKey, sourcesPayload);
            }
          }
        }
        updateColumnCollapse(table, indices, sourcesPayload);
        refreshOverflowState(table, wrapper);
      });

      const tbody = table.querySelector(':scope > tbody');
      if (tbody) {
        new MutationObserver(refreshAll).observe(tbody, {childList: true});
      }
    });
  }

  function bindAllSmartTableDom() {
    bindValueGrids();
    bindImports();
    bindSettingsTables();
  }

  bindAllSmartTableDom();
  if (!window.__smartTableDomObserver) {
    let scheduled = false;
    window.__smartTableDomObserver = new MutationObserver(() => {
      if (scheduled) {
        return;
      }
      scheduled = true;
      queueMicrotask(() => {
        scheduled = false;
        bindAllSmartTableDom();
      });
    });
    window.__smartTableDomObserver.observe(document.documentElement, {childList: true, subtree: true});
  }

  function isTruthyPasteValue(value) {
    const normalized = value.trim().toLowerCase();
    return normalized !== '' && normalized !== '0' && normalized !== 'false' && normalized !== 'no';
  }

  function writeSelectCellValue(select, rawValue) {
    const normalized = rawValue.trim().toLowerCase();
    const match = Array.from(select.options).find(
      (option) => option.value.toLowerCase() === normalized || option.text.trim().toLowerCase() === normalized
    );
    if (!match) {
      return;
    }
    select.value = match.value;
    select.dispatchEvent(new Event('change', {bubbles: true}));
  }

  function writeRichTextCellValue(td, rawValue) {
    if (active && active.td === td) {
      closeEditor(active);
    }
    const textarea = td.querySelector('textarea');
    if (!textarea) {
      return;
    }
    textarea.value = Craft.escapeHtml(rawValue);
    syncRichTextDisplay(td);
  }

  function writePastedCellValue(td, rawValue) {
    if (td.classList.contains('richtext-cell')) {
      writeRichTextCellValue(td, rawValue);
      return;
    }

    const checkbox = td.querySelector('input[type="checkbox"]');
    if (checkbox) {
      checkbox.checked = isTruthyPasteValue(rawValue);
      checkbox.dispatchEvent(new Event('change', {bubbles: true}));
      return;
    }

    const select = td.querySelector('select');
    if (select) {
      writeSelectCellValue(select, rawValue);
      return;
    }

    // Covers every remaining column type this field renders as a real,
    // directly-settable input: singleline/number (a <textarea>, per
    // editableTable.twig's default cell case) and date/color/email/url
    // (a plain <input>, per that same template's special cases for each).
    const field = td.querySelector('textarea, input:not([type="hidden"])');
    if (!field) {
      return;
    }
    field.value = rawValue;
    field.dispatchEvent(new Event('input', {bubbles: true}));
    field.dispatchEvent(new Event('change', {bubbles: true}));
  }

  function pasteBlock(table, originTr, originTd, text) {
    const originIndex = Array.from(originTr.children).indexOf(originTd);
    if (originIndex === -1) {
      return;
    }

    const relationIndexes = new Set(scanRelationsColumns(table).map((column) => column.index));
    const editableTable = jqueryData(table, 'editable-table');

    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    if (lines.length > 1 && lines[lines.length - 1] === '') {
      lines.pop();
    }

    let tr = originTr;
    for (let rowOffset = 0; rowOffset < lines.length; rowOffset++) {
      if (rowOffset > 0) {
        const nextTr = tr.nextElementSibling;
        if (nextTr) {
          tr = nextTr;
        } else if (editableTable) {
          const rowObj = editableTable.addRow(false);
          if (!rowObj) {
            break;
          }
          tr = rowObj.$tr[0];
        } else {
          break;
        }
      }

      lines[rowOffset].split('\t').forEach((value, colOffset) => {
        const index = originIndex + colOffset;
        if (relationIndexes.has(index)) {
          return;
        }
        const targetTd = tr.children[index];
        if (targetTd) {
          writePastedCellValue(targetTd, value);
        }
      });
    }
  }

  function parsePasteLines(text) {
    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    if (lines.length > 1 && lines[lines.length - 1] === '') {
      lines.pop();
    }
    return lines;
  }

  function pasteValueForColumn(rawValue, sampleValue, {richText = false} = {}) {
    if (typeof sampleValue === 'boolean') {
      return isTruthyPasteValue(rawValue);
    }
    if (Array.isArray(sampleValue)) {
      return sampleValue;
    }
    if (richText) {
      const trimmed = rawValue.trim();
      if (!trimmed) {
        return '';
      }
      return /<[a-z][\s\S]*>/i.test(trimmed) ? trimmed : `<p>${Craft.escapeHtml(trimmed)}</p>`;
    }
    return rawValue;
  }

  function pasteBlockCraftTableUi(root, table, originTr, originTd, text) {
    const api = uiApiFor(root);
    const path = tableValuePath(root);
    if (!api || !path.length) {
      return false;
    }

    const cells = navigableCells(originTr);
    const originColIndex = cells.indexOf(originTd);
    if (originColIndex === -1) {
      return false;
    }

    const relationIndexes = new Set(scanRelationsColumns(table).map((column) => column.index));
    const tableValue = readTableValue(api, path) || {};
    const rowKeys = Object.keys(tableValue);
    const originRowKey = rowKeyForTr(originTr, tableValue);
    let originRowIndex = rowKeys.indexOf(originRowKey);
    if (originRowIndex === -1) {
      originRowIndex = dataRows(table).indexOf(originTr);
    }
    if (originRowIndex === -1) {
      return false;
    }

    const sampleRow = tableValue[rowKeys[originRowIndex]] || tableValue[rowKeys[0]] || {};
    const lines = parsePasteLines(text);
    const next = {};
    rowKeys.forEach((key) => {
      next[key] = structuredClone(tableValue[key]);
    });
    const orderedKeys = Object.keys(next);

    for (let rowOffset = 0; rowOffset < lines.length; rowOffset++) {
      const targetIndex = originRowIndex + rowOffset;
      while (orderedKeys.length <= targetIndex) {
        const newKey = nextKeyedRowId(next);
        orderedKeys.push(newKey);
        next[newKey] = emptyRowFrom(sampleRow);
      }
      const rowKey = orderedKeys[targetIndex];
      const row = next[rowKey];
      const targetTr =
        dataRows(table)[targetIndex] ||
        (rowOffset === 0 ? originTr : null);
      lines[rowOffset].split('\t').forEach((value, colOffset) => {
        const cell = cells[originColIndex + colOffset];
        if (!cell) {
          return;
        }
        const columnKey = cell.getAttribute('data-column');
        const absoluteIndex = Array.from(originTr.children).indexOf(cell);
        if (!columnKey || relationIndexes.has(absoluteIndex)) {
          return;
        }
        const richText = !!(
          cell.querySelector('.ck-editor, .ck-editor__editable') ||
          (targetTr &&
            targetTr.children[absoluteIndex]?.querySelector?.('.ck-editor, .ck-editor__editable')) ||
          originTd === cell
        );
        row[columnKey] = pasteValueForColumn(value, row[columnKey] ?? sampleRow[columnKey], {richText});
      });
    }

    const rebuilt = {};
    orderedKeys.forEach((key) => {
      rebuilt[key] = next[key];
    });
    api.setValue(path, rebuilt);
    return true;
  }

  if (!listenersBound) {
    document.addEventListener(
      'paste',
      (event) => {
        const td = event.target.closest('.smarttable-scroll table.editable td');
        if (!td || isActionCell(td)) {
          return;
        }
        const tr = td.closest('tr[data-id], tr[data-row-id]');
        const table = td.closest('table.editable');
        if (!tr || !table) {
          return;
        }
        const text = event.clipboardData?.getData('text/plain');
        if (!text || !/[\t\r\n]/.test(text)) {
          return;
        }

        const root = craftTableUiEl(table);
        if (root) {
          // Native TableControl already pastes into singleline/number/select/etc.
          // Take over when the origin cell is rich text (or otherwise outside that
          // allowlist) so multi-row paste still grows the table and fills CKEditor.
          const columnKey = td.getAttribute('data-column');
          const nativeTypes = new Set([
            'singleline',
            'heading',
            'multiline',
            'number',
            'email',
            'url',
            'checkbox',
            'lightswitch',
            'select',
          ]);
          const payloadType = (() => {
            try {
              const payload = JSON.parse(root.dataset.payload || '{}');
              let found = null;
              const walk = (node) => {
                if (!node || found) {
                  return;
                }
                if (node.props?.columns?.[columnKey]?.type) {
                  found = node.props.columns[columnKey].type;
                  return;
                }
                if (Array.isArray(node)) {
                  node.forEach(walk);
                  return;
                }
                if (typeof node === 'object') {
                  Object.values(node).forEach(walk);
                }
              };
              walk(payload);
              return found;
            } catch (e) {
              return null;
            }
          })();
          if (payloadType && nativeTypes.has(payloadType)) {
            return;
          }
          if (!pasteBlockCraftTableUi(root, table, tr, td, text)) {
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          return;
        }

        event.preventDefault();
        event.stopPropagation();
        pasteBlock(table, tr, td, text);
      },
      true
    );
  }

  function columnIndexOf(table, selector) {
    const headers = table.querySelectorAll(':scope > thead th');
    for (let i = 0; i < headers.length; i++) {
      if (headers[i].querySelector(selector)) {
        return i;
      }
    }
    return null;
  }

  function scanSettingsColumns(table) {
    return {
      typeIndex: columnIndexOf(table, '[data-smarttable-settings-type-col]'),
      optionsIndex: columnIndexOf(table, '[data-smarttable-settings-options-col]'),
      sourceIndex: columnIndexOf(table, '[data-smarttable-settings-source-col]'),
    };
  }

  function readSourcesPayload(table) {
    return readJsonScript(table.closest('.smarttable-settings'), '[data-smarttable-sources]', {});
  }

  function isRelationsType(sourcesPayload, typeKey) {
    return Object.prototype.hasOwnProperty.call(sourcesPayload, typeKey);
  }

  function rowTypeValue(tr, typeIndex) {
    return tr.children[typeIndex]?.querySelector('select')?.value ?? '';
  }

  function updateSettingsRowVisibility(tr, {typeIndex, optionsIndex, sourceIndex}, sourcesPayload) {
    if (typeIndex === null) {
      return;
    }
    const typeKey = rowTypeValue(tr, typeIndex);
    if (optionsIndex !== null) {
      tr.children[optionsIndex]?.classList.toggle('smarttable-conditional-cell--visible', typeKey === 'select');
    }
    if (sourceIndex !== null) {
      tr.children[sourceIndex]?.classList.toggle('smarttable-conditional-cell--visible', isRelationsType(sourcesPayload, typeKey));
    }
  }

  function updateColumnCollapse(table, {typeIndex, optionsIndex, sourceIndex}, sourcesPayload) {
    if (typeIndex === null) {
      return;
    }
    const rows = dataRows(table);
    const headerRow = table.querySelector(':scope > thead > tr');

    const setColumnHidden = (index, isHidden) => {
      if (index === null) {
        return;
      }
      if (headerRow?.children[index]) {
        headerRow.children[index].hidden = isHidden;
      }
      rows.forEach((tr) => {
        if (tr.children[index]) {
          tr.children[index].hidden = isHidden;
        }
      });
    };

    setColumnHidden(optionsIndex, !rows.some((tr) => rowTypeValue(tr, typeIndex) === 'select'));
    setColumnHidden(sourceIndex, !rows.some((tr) => isRelationsType(sourcesPayload, rowTypeValue(tr, typeIndex))));
  }

  function refreshOverflowState(table, wrapper) {
    const inputDiv = table.closest('.input');
    if (!inputDiv || !wrapper) {
      return;
    }
    wrapper.classList.toggle('smarttable-has-overflow', inputDiv.scrollWidth > inputDiv.clientWidth);
  }

  function buildSourceChecklistHtml(colId, typeKey, sourcesPayload) {
    const name = `columns[${colId}][source]`;
    const items = (sourcesPayload[typeKey] || [])
      .map((source, i) => {
        const id = `columns-${colId}-source-${i}`;
        return (
          '<div class="checkbox-select-item">' +
          `<input type="checkbox" class="checkbox" id="${Craft.escapeHtml(id)}" name="${Craft.escapeHtml(name)}[]" value="${Craft.escapeHtml(source.handle)}">` +
          `<label for="${Craft.escapeHtml(id)}">${Craft.escapeHtml(source.name)}</label>` +
          '</div>'
        );
      })
      .join('');
    return (
      `<div class="smarttable-source-checklist">` +
      `<fieldset class="checkbox-select">` +
      `<input type="hidden" name="${Craft.escapeHtml(name)}">` +
      `${items}` +
      `</fieldset>` +
      `</div>`
    );
  }

})();
