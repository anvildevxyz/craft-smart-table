<?php

namespace anvildevxyz\smarttable\assetbundles;

use craft\ckeditor\web\assets\ckeditor\CkeditorAsset;
use craft\web\AssetBundle;
use craft\web\assets\cp\CpAsset;

class SmartTableFieldAsset extends AssetBundle
{
    public function init(): void
    {
        $this->sourcePath = '@anvildevxyz/smarttable/web';

        $this->depends = [
            CpAsset::class,
        ];

        // craftcms/ckeditor 6.x ships no AssetBundle at all (a clean break,
        // not a rename — its CP assets register through a CkeditorAssets
        // service now, see the two registerAssetBundle() call sites in
        // SmartTableField.php). Yii's depends resolution would instantiate
        // this class by name, so it can only go in the array when it's
        // real — on Craft 6 it isn't, and class_exists() (unlike
        // `instanceof`) never autoloads/fatals on a missing class.
        if (class_exists(CkeditorAsset::class)) {
            $this->depends[] = CkeditorAsset::class;
        }

        $this->js = [
            'js/smart-table-field.js',
        ];

        $this->css = [
            'css/smart-table-field.css',
        ];

        parent::init();
    }
}
