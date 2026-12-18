<?php

declare(strict_types=1);

namespace anvildevxyz\smarttable\ui;

use CraftCms\Cms\Ui\ControlPayload;
use CraftCms\Cms\Ui\Controls\Control;
use CraftCms\Cms\Ui\UiHtmlRenderer;

/**
 * Craft 6 only. Renders a column's cell value as pre-built HTML, verbatim —
 * the replacement for editableTable's old `'type' => 'html'` column type,
 * which Craft 6's rewritten Ui\Controls\TableColumn doesn't recognize at
 * all (confirmed empirically: `TableColumn::control('x', ['type' =>
 * 'html'])` throws "Unknown Table column type [html]", the same as any
 * other unrecognized type string — this isn't specific to this plugin's
 * usage of it).
 *
 * `renderHtml()` reads `$value` — the per-row cell value the renderer
 * already resolves — not any state on the control instance, so one shared
 * instance per column (set once in a `cols` config, same as any other
 * built-in type) renders correctly for every row. This is how Craft's own
 * built-in controls work too (see `CkeditorControl::renderHtml()`), not a
 * pattern invented for this fix.
 *
 * Every call site that uses this already produces real, already-working
 * HTML (`craft\helpers\Cp::elementSelectHtml()`, a native "checkbox list"
 * macro, ...) through APIs confirmed unaffected by Craft 6 — only the
 * outer column-type wrapper broke, not the HTML generation itself.
 *
 * @since Craft 6 compatibility
 */
final class RawHtmlControl extends Control
{
    public static function renderHtml(ControlPayload $control, mixed $value, array $attributes, UiHtmlRenderer $renderer): string
    {
        return is_string($value) ? $value : '';
    }

    public function component(): string
    {
        // Registered client-side via window.Cp.booting in smart-table-field.js
        // so <craft-table-ui> can mount it. Settings' Relation source column
        // no longer uses this (Choice checkboxes do); kept for any remaining
        // raw-HTML cells and for TableColumn::control()'s registration check.
        return 'smart-table:raw-html';
    }
}
