// Desktop Setup stamps the display version; source checkouts have no build stamp.
const releases = 'https://github.com/olafmeneses/mafw/releases';

export function setupHelp({ version, version_name = '' }, platform) {
  const prefix = version + ' (';
  const desktop = version_name.endsWith(' desktop') ||
    (version_name.startsWith(prefix) && /^(?:[a-f0-9]{12}|local)\)$/.test(version_name.slice(prefix.length)));

  if (!desktop) return {
    stopped: 'Run this in the MAFW folder.',
    missing: 'In the MAFW folder, use Node 22.12 or newer.',
    startCommand: 'npm start',
    installCommand: 'npm run setup',
    voiceCommand: 'npm run mafw -- setup-voice',
  };

  const suffix = /Mac/.test(platform) ? '.command' : /Win/.test(platform) ? '.cmd' : '.sh';
  return {
    stopped: 'Run MAFW Setup again to restart the companion. Then reload MAFW on the extensions page.',
    missing: 'Download and run MAFW Setup. Then open Finish setup.html in the installed MAFW folder.',
    downloads: releases + '/tag/v' + version,
    voice: 'Run setup-voice' + suffix + ' in the installed MAFW folder (one level above extension).',
  };
}
