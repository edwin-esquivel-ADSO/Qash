const fs = require('fs');
const path = require('path');
const {
  CodeGenerator,
  createRunOncePlugin,
  withAndroidManifest,
  withAppBuildGradle,
  withDangerousMod,
  withGradleProperties,
  withMainActivity,
  withMainApplication,
} = require('@expo/config-plugins');

const PLUGIN_NAME = 'qash-notification-listener';
const PLUGIN_VERSION = '1.0.0';
const SERVICE_CLASS = 'com.adso.qash.notifications.QashNotificationListener';
const PACKAGE_IMPORT = 'com.adso.qash.notifications.QashNotificationPackage';
const BIND_PERMISSION = 'android.permission.BIND_NOTIFICATION_LISTENER_SERVICE';
const LISTENER_ACTION = 'android.service.notification.NotificationListenerService';

const KOTLIN_SOURCE_FILES = [
  'QashNotificationEventBus.kt',
  'QashNotificationListener.kt',
  'QashNotificationModule.kt',
  'QashNotificationPackage.kt',
];

const DATA_EXTRACTION_RULES_XML = `<?xml version="1.0" encoding="utf-8"?>
<data-extraction-rules>
  <cloud-backup>
    <exclude domain="root" path="." />
    <exclude domain="file" path="." />
    <exclude domain="database" path="." />
    <exclude domain="sharedpref" path="." />
  </cloud-backup>
  <device-transfer>
    <exclude domain="root" path="." />
    <exclude domain="file" path="." />
    <exclude domain="database" path="." />
    <exclude domain="sharedpref" path="." />
  </device-transfer>
</data-extraction-rules>
`;

function isNotificationListenerEnabled() {
  return process.env.QASH_ENABLE_NOTIFICATION_LISTENER === 'true';
}

function applySecurityHardeningToManifest(androidManifest) {
  const manifest = androidManifest.manifest || (androidManifest.manifest = {});
  manifest.$ = manifest.$ || {};
  if (!manifest.$['xmlns:tools']) {
    manifest.$['xmlns:tools'] = 'http://schemas.android.com/tools';
  }

  const applications = manifest.application;
  if (!Array.isArray(applications) || applications.length === 0) {
    return androidManifest;
  }

  const app = applications[0];
  app.$ = app.$ || {};
  app.$['android:allowBackup'] = 'false';
  app.$['android:fullBackupContent'] = 'false';
  app.$['android:usesCleartextTraffic'] = 'false';
  app.$['android:dataExtractionRules'] = '@xml/qash_data_extraction_rules';
  const existingReplace = app.$['tools:replace']
    ? String(app.$['tools:replace'])
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
  for (const attr of [
    'android:allowBackup',
    'android:fullBackupContent',
    'android:usesCleartextTraffic',
    'android:dataExtractionRules',
  ]) {
    if (!existingReplace.includes(attr)) {
      existingReplace.push(attr);
    }
  }
  app.$['tools:replace'] = existingReplace.join(',');
  return androidManifest;
}

function applyNotificationServiceToManifest(androidManifest, options = {}) {
  const includeListenerService = options.includeListenerService !== false;
  applySecurityHardeningToManifest(androidManifest);

  const applications = androidManifest.manifest && androidManifest.manifest.application;
  if (!Array.isArray(applications) || applications.length === 0) {
    return androidManifest;
  }

  const app = applications[0];
  const services = Array.isArray(app.service) ? app.service : (app.service = []);

  if (!includeListenerService) {
    app.service = services.filter(
      (item) => !(item && item.$ && item.$['android:name'] === SERVICE_CLASS),
    );
    return androidManifest;
  }

  let serviceEntry = services.find(
    (item) => item && item.$ && item.$['android:name'] === SERVICE_CLASS,
  );

  if (!serviceEntry) {
    serviceEntry = {
      $: {
        'android:name': SERVICE_CLASS,
        'android:label': 'Qash Lector Bancario',
        'android:permission': BIND_PERMISSION,
        'android:exported': 'true',
      },
      'intent-filter': [
        {
          action: [{ $: { 'android:name': LISTENER_ACTION } }],
        },
      ],
    };
    services.push(serviceEntry);
  } else {
    serviceEntry.$ = serviceEntry.$ || {};
    serviceEntry.$['android:name'] = SERVICE_CLASS;
    serviceEntry.$['android:label'] = serviceEntry.$['android:label'] || 'Qash Lector Bancario';
    serviceEntry.$['android:permission'] = BIND_PERMISSION;
    serviceEntry.$['android:exported'] = 'true';

    const filters = Array.isArray(serviceEntry['intent-filter'])
      ? serviceEntry['intent-filter']
      : (serviceEntry['intent-filter'] = []);
    const hasAction = filters.some(
      (f) =>
        Array.isArray(f.action) &&
        f.action.some((a) => a && a.$ && a.$['android:name'] === LISTENER_ACTION),
    );
    if (!hasAction) {
      filters.push({
        action: [{ $: { 'android:name': LISTENER_ACTION } }],
      });
    }
  }

  return androidManifest;
}

function registerPackageInMainApplication(contents, language) {
  if (language !== 'java' && language !== 'kt') {
    throw new Error(`[${PLUGIN_NAME}] Lenguaje no soportado en MainApplication: ${language}`);
  }

  let updated = contents;
  const importRegex =
    language === 'java'
      ? new RegExp(`^\\s*import\\s+${PACKAGE_IMPORT.replace(/\./g, '\\.')};`, 'm')
      : new RegExp(`^\\s*import\\s+${PACKAGE_IMPORT.replace(/\./g, '\\.')}\\b`, 'm');

  if (!importRegex.test(updated)) {
    const importLine = language === 'java' ? `import ${PACKAGE_IMPORT};` : `import ${PACKAGE_IMPORT}`;
    const importMerge = CodeGenerator.mergeContents({
      tag: 'qash-notification-import',
      src: updated,
      newSrc: importLine,
      anchor: /^package\s+[\w.]+;?$/m,
      offset: 1,
      comment: '//',
    });
    if (importMerge.didMerge || importMerge.didClear) {
      updated = importMerge.contents;
    }
  }

  if (language === 'java') {
    if (!/^\s*packages\.add\(\s*new\s+QashNotificationPackage\(\s*\)\s*\);/m.test(updated)) {
      const addMerge = CodeGenerator.mergeContents({
        tag: 'qash-notification-package',
        src: updated,
        newSrc: '      packages.add(new QashNotificationPackage());',
        anchor: /List<ReactPackage>\s+packages\s*=\s*new\s+PackageList\(this\)\.getPackages\(\);/,
        offset: 1,
        comment: '//',
      });
      updated = addMerge.contents;
    }
  } else if (!/^\s*add\(\s*QashNotificationPackage\(\s*\)\s*\)/m.test(updated)) {
    const addMerge = CodeGenerator.mergeContents({
      tag: 'qash-notification-package',
      src: updated,
      newSrc: '              add(QashNotificationPackage())',
      anchor: /PackageList\(this\)\.packages\.apply\s*\{/,
      offset: 1,
      comment: '//',
    });
    updated = addMerge.contents;
  }

  return updated;
}

function applyFlagSecureInMainActivity(contents, language) {
  if (language !== 'java' && language !== 'kt') {
    throw new Error(`[${PLUGIN_NAME}] Lenguaje no soportado en MainActivity: ${language}`);
  }

  let updated = contents;
  const hasWindowManagerImport = /^\s*import\s+android\.view\.WindowManager\b/m.test(updated);
  if (!hasWindowManagerImport) {
    const importLine =
      language === 'java'
        ? 'import android.view.WindowManager;'
        : 'import android.view.WindowManager';
    const importMerge = CodeGenerator.mergeContents({
      tag: 'qash-flag-secure-import',
      src: updated,
      newSrc: importLine,
      anchor: /^package\s+[\w.]+;?$/m,
      offset: 1,
      comment: '//',
    });
    if (importMerge.didMerge || importMerge.didClear) {
      updated = importMerge.contents;
    }
  }

  const secureCall =
    language === 'java'
      ? '    getWindow().setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE);'
      : '    window.setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE)';

  if (!/FLAG_SECURE/.test(updated)) {
    const onCreateMerge = CodeGenerator.mergeContents({
      tag: 'qash-flag-secure-window',
      src: updated,
      newSrc: secureCall,
      anchor: /super\.onCreate\([^\)]*\);?/,
      offset: 1,
      comment: '//',
    });
    updated = onCreateMerge.contents;
  }

  return updated;
}

function copyDataExtractionRulesXml(platformRoot) {
  const xmlDir = path.join(platformRoot, 'app', 'src', 'main', 'res', 'xml');
  fs.mkdirSync(xmlDir, { recursive: true });
  fs.writeFileSync(
    path.join(xmlDir, 'qash_data_extraction_rules.xml'),
    DATA_EXTRACTION_RULES_XML,
    'utf8',
  );
}

function copyNativeSourcesToAndroidProject(srcDir, platformRoot) {
  const pkgSegments = ['app', 'src', 'main', 'java', 'com', 'adso', 'qash', 'notifications'];
  const destDir = path.join(platformRoot, ...pkgSegments);
  fs.mkdirSync(destDir, { recursive: true });

  for (const fileName of KOTLIN_SOURCE_FILES) {
    const srcFile = path.join(srcDir, fileName);
    if (!fs.existsSync(srcFile)) {
      throw new Error(`[${PLUGIN_NAME}] Archivo nativo Kotlin faltante: ${srcFile}`);
    }
    const destFile = path.join(destDir, fileName);
    fs.copyFileSync(srcFile, destFile);
  }

  copyDataExtractionRulesXml(platformRoot);

  const proguardPath = path.join(platformRoot, 'app', 'proguard-rules.pro');
  if (fs.existsSync(proguardPath)) {
    const existingProguard = fs.readFileSync(proguardPath, 'utf8');
    if (!existingProguard.includes('com.adso.qash.notifications')) {
      fs.writeFileSync(
        proguardPath,
        `${existingProguard.trimEnd()}\n\n# Mantener bridge nativo Qash para metodos @ReactMethod y NotificationListenerService\n-keep class com.adso.qash.notifications.** { *; }\n`,
        'utf8',
      );
    }
  }
}

function applyR8Properties(properties) {
  const upsert = (key, value) => {
    const existing = properties.find((item) => item.type === 'property' && item.key === key);
    if (existing) {
      existing.value = value;
    } else {
      properties.push({ type: 'property', key, value });
    }
  };
  upsert('android.enableMinifyInReleaseBuilds', 'true');
  upsert('android.enableShrinkResourcesInReleaseBuilds', 'true');
  upsert('android.enablePngCrunchInReleaseBuilds', 'true');
  return properties;
}

function applyR8ReleaseBuildGradle(contents) {
  let updated = contents;
  if (/minifyEnabled\s+enableMinifyInReleaseBuilds/.test(updated)) {
    updated = updated.replace(/minifyEnabled\s+enableMinifyInReleaseBuilds/g, 'minifyEnabled true');
  }
  if (/shrinkResources\s+enableShrinkResources\.toBoolean\(\)/.test(updated)) {
    updated = updated.replace(
      /shrinkResources\s+enableShrinkResources\.toBoolean\(\)/g,
      'shrinkResources true',
    );
  }
  return updated;
}

const withQashNotificationListener = (config) => {
  const includeListener = isNotificationListenerEnabled();

  config = withAndroidManifest(config, (cfg) => {
    cfg.modResults = applyNotificationServiceToManifest(cfg.modResults, {
      includeListenerService: includeListener,
    });
    return cfg;
  });

  config = withGradleProperties(config, (cfg) => {
    cfg.modResults = applyR8Properties(cfg.modResults);
    return cfg;
  });

  config = withAppBuildGradle(config, (cfg) => {
    cfg.modResults.contents = applyR8ReleaseBuildGradle(cfg.modResults.contents);
    return cfg;
  });

  if (includeListener) {
    config = withMainApplication(config, (cfg) => {
      cfg.modResults.contents = registerPackageInMainApplication(
        cfg.modResults.contents,
        cfg.modResults.language,
      );
      return cfg;
    });
  }

  config = withMainActivity(config, (cfg) => {
    cfg.modResults.contents = applyFlagSecureInMainActivity(
      cfg.modResults.contents,
      cfg.modResults.language,
    );
    return cfg;
  });

  config = withDangerousMod(config, [
    'android',
    async (cfg) => {
      if (includeListener) {
        const srcDir = path.join(
          cfg.modRequest.projectRoot,
          'src',
          'services',
          'notifications',
          'native',
        );
        copyNativeSourcesToAndroidProject(srcDir, cfg.modRequest.platformProjectRoot);
      } else {
        copyDataExtractionRulesXml(cfg.modRequest.platformProjectRoot);
      }
      return cfg;
    },
  ]);

  return config;
};

const plugin = createRunOncePlugin(withQashNotificationListener, PLUGIN_NAME, PLUGIN_VERSION);
plugin.isNotificationListenerEnabled = isNotificationListenerEnabled;
plugin.applySecurityHardeningToManifest = applySecurityHardeningToManifest;
plugin.applyNotificationServiceToManifest = applyNotificationServiceToManifest;
plugin.registerPackageInMainApplication = registerPackageInMainApplication;
plugin.applyFlagSecureInMainActivity = applyFlagSecureInMainActivity;
plugin.copyDataExtractionRulesXml = copyDataExtractionRulesXml;
plugin.copyNativeSourcesToAndroidProject = copyNativeSourcesToAndroidProject;
plugin.applyR8Properties = applyR8Properties;
plugin.applyR8ReleaseBuildGradle = applyR8ReleaseBuildGradle;

module.exports = plugin;
