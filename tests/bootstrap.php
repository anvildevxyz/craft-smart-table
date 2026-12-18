<?php

declare(strict_types=1);

$loader = require dirname(__DIR__) . '/vendor/autoload.php';

// If vendor/ is a symlink (e.g. a git worktree sharing it), Composer's
// PSR-4 map can point this namespace at the wrong checkout's src/.
// This override keeps every other vendor mapping intact, and always
// uses this checkout's own src/ for its own classes.
$loader->setPsr4('anvildevxyz\\smarttable\\', [dirname(__DIR__) . '/src']);

// Loads the \Craft class definition only — no app boot, no DB. Craft::t()
// (and anything else static that checks Craft::$app first) degrades to its
// plain-PHP fallback when $app is null, which is enough for the settings/
// validation logic under test here.
$root = dirname(__DIR__);

// Craft 5 bundles its own copy of Yii.php inside craftcms/cms; Craft 6
// drops that bundled copy and relies on the plain yiisoft/yii2 dependency
// directly (confirmed: vendor/craftcms/cms/lib/yii2/Yii.php doesn't exist
// there, vendor/yiisoft/yii2/Yii.php does).
$yiiFacade = $root . '/vendor/craftcms/cms/lib/yii2/Yii.php';
if (!file_exists($yiiFacade)) {
    $yiiFacade = $root . '/vendor/yiisoft/yii2/Yii.php';
}
require $yiiFacade;

// Craft 6 moved the global \Craft facade out of craftcms/cms entirely, into
// the yii2-adapter package instead (vendor/craftcms/cms/src/Craft.php simply
// doesn't exist there). Craft 5 still has it at the original path.
$craftFacade = $root . '/vendor/craftcms/cms/src/Craft.php';
if (!file_exists($craftFacade)) {
    $craftFacade = $root . '/vendor/craftcms/yii2-adapter/legacy/Craft.php';
}
require $craftFacade;

// On Craft 6, craft\base\Field and friends only resolve to the real
// CraftCms\Cms\... classes once craftcms/yii2-adapter's class_alias() calls
// have run — normal app boot (Laravel's service-provider discovery) does
// this automatically, a bare require of the autoloader does not. No-op on
// Craft 5, where the adapter isn't installed at all.
if (class_exists(\CraftCms\Yii2Adapter\ClassAliases::class)) {
    (new \CraftCms\Yii2Adapter\ClassAliases())->register();
}

// Craft 6's Craft::t() routes through a real Laravel Facade (I18N) instead
// of the old no-app-tolerant fallback this bootstrap's docblock describes —
// with no facade root set, it hard-throws ("A facade root has not been
// set") instead of returning the source string. Stand in a container
// binding a translate() that does the same placeholder interpolation Craft
// 5's fallback did, restoring the behavior this suite was built to rely on.
// No-op on Craft 5, where Illuminate\Support\Facades\Facade isn't installed.
if (class_exists(\Illuminate\Support\Facades\Facade::class)) {
    $container = new \Illuminate\Container\Container();
    $container->instance(\CraftCms\Cms\Translation\I18N::class, new class() {
        public function translate(\Stringable|string|null $message, array $parameters = [], ?string $category = null, ?string $locale = null): string
        {
            $message = (string) $message;
            foreach ($parameters as $key => $value) {
                $message = str_replace('{' . $key . '}', (string) $value, $message);
            }

            return $message;
        }
    });
    \Illuminate\Support\Facades\Facade::setFacadeApplication($container);

    // The global app() helper (used by, among other things, the deprecated
    // addError()/hasErrors() shims below, indirectly) resolves against
    // Container::getInstance() specifically, a *different* static slot
    // than Facade's own application reference — binding one doesn't set
    // the other. Keeping both pointed at the same container means a stub
    // bound through either helper is visible to both.
    \Illuminate\Container\Container::setInstance($container);

    // addError()/hasErrors()'s own deprecated-usage logging (LegacyUsage)
    // needs a real Illuminate\Foundation\Application (base_path() and
    // friends) to record *where* the call came from — far more app than
    // this bare bootstrap sets up, and not needed for what these tests
    // actually check. Stubbing it out is a no-op functionally: it only
    // ever logs, it never affects addError()/hasErrors()'s own behavior.
    $container->instance(\CraftCms\Yii2Adapter\LooseEnds\LegacyUsage::class, new class() {
        public function add(mixed ...$args): void
        {
        }
    });

    // errors() (the real method addError()/hasErrors() delegate to) merges
    // in session('errors') on first access — a Laravel convention for
    // carrying validation errors across a redirect-back, meaningless here.
    // Bound under the plain string key, matching how the session() helper
    // resolves it (app('session'), not a class name).
    $container->instance('session', new class() {
        public function get(string $key, mixed $default = null): mixed
        {
            return $default;
        }
    });
}

// Craft 6's addError()/hasErrors()/getErrors() (which this suite's
// validateColumns() tests call directly) aren't real methods on Component
// at all — they're deprecated legacy shims from yii2-adapter's
// ValidateMixin, registered onto Component via Laravel's Macroable
// ::mixin() during normal app boot (a service provider's job). A bare
// script never runs that, so they throw BadMethodCallException without
// this. No-op on Craft 5, where Component/ValidateMixin don't exist.
if (class_exists(\CraftCms\Yii2Adapter\Mixins\ValidateMixin::class)) {
    \CraftCms\Cms\Component\Component::mixin(new \CraftCms\Yii2Adapter\Mixins\ValidateMixin());
}
