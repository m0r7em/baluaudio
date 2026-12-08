// Decides whether a playing video is a movie or a TV show. Pure: facts in, verdict out.
(function (root) {
  'use strict';

  // Places that mostly carry films and shows. The pattern is tested on "host/path".
  const SERVICES = [
    [/(^|\.)netflix\.com/, 'Netflix'], [/(^|\.)disneyplus\.com/, 'Disney+'], [/(^|\.)primevideo\.com/, 'Prime Video'],
    [/(^|\.)amazon\.[a-z.]+\/.*(video|gp\/video|dp\/)/, 'Prime Video'], [/(^|\.)(hbo)?max\.com/, 'HBO Max'],
    [/(^|\.)hulu\.com/, 'Hulu'], [/(^|\.)paramountplus\.com/, 'Paramount+'], [/(^|\.)peacocktv\.com/, 'Peacock'],
    [/(^|\.)tv\.apple\.com/, 'Apple TV'], [/(^|\.)crunchyroll\.com/, 'Crunchyroll'], [/(^|\.)mubi\.com/, 'MUBI'],
    [/(^|\.)rakuten\.tv/, 'Rakuten TV'], [/(^|\.)tubitv\.com/, 'Tubi'], [/(^|\.)pluto\.tv/, 'Pluto TV'],
    [/(^|\.)plex\.tv/, 'Plex'], [/(^|\.)app\.emby\.media/, 'Emby'], [/(^|\.)stremio\.com/, 'Stremio'],
    [/(^|\.)ardmediathek\.de/, 'ARD Mediathek'], [/(^|\.)zdf\.de/, 'ZDF'], [/(^|\.)arte\.tv/, 'ARTE'],
    [/(^|\.)joyn\.(de|at|ch)/, 'Joyn'], [/(^|\.)plus\.rtl\.de/, 'RTL+'], [/(^|\.)wowtv\.de/, 'WOW'],
    [/(^|\.)sky\.(de|it|com)/, 'Sky'], [/(^|\.)nowtv\.(com|it)/, 'NOW'], [/(^|\.)magentatv\.de|web\.magentatv/, 'MagentaTV'],
    [/(^|\.)waipu\.tv/, 'waipu.tv'], [/(^|\.)zattoo\.com/, 'Zattoo'], [/(^|\.)on\.orf\.at|tvthek\.orf\.at/, 'ORF ON'],
    [/(^|\.)servustv\.com/, 'ServusTV'], [/(^|\.)raiplay\.it/, 'RaiPlay'], [/mediasetinfinity\.mediaset\.it/, 'Mediaset Infinity'],
    [/(^|\.)bbc\.co\.uk\/iplayer/, 'BBC iPlayer'], [/(^|\.)itv\.com/, 'ITVX'], [/(^|\.)channel4\.com/, 'Channel 4'],
    [/(^|\.)france\.tv/, 'France TV'], [/(^|\.)canalplus\.com/, 'Canal+'], [/(^|\.)play\.srf\.ch|srf\.ch\/play/, 'Play SRF'],
    [/(^|\.)filmin\.(es|pt)/, 'Filmin'], [/(^|\.)starz\.com/, 'Starz'], [/(^|\.)discoveryplus\.com/, 'discovery+'],
    [/(^|\.)criterionchannel\.com/, 'Criterion Channel'], [/(^|\.)viki\.com/, 'Viki'], [/(^|\.)kanopy\.com/, 'Kanopy'],
  ];
  const SERVER_APPS = [/jellyfin/i, /\bplex\b/i, /\bemby\b/i, /\bkodi\b/i]; // home servers, by page title
  const NOT_FILMS = /(^|\.)(meet\.google\.com|zoom\.us|teams\.(microsoft|live)\.com|twitch\.tv|kick\.com|tiktok\.com|instagram\.com|facebook\.com|x\.com|twitter\.com|reddit\.com|discord\.com|udemy\.com|coursera\.org|spotify\.com|soundcloud\.com|music\.youtube\.com|whereby\.com|jit\.si)$/;
  const MIXED = /(^|\.)(youtube\.com|youtu\.be|vimeo\.com|dailymotion\.com|ok\.ru|bilibili\.com)$/;
  // Title hints. Episodes make it a show, whole films and documentaries a movie.
  const EPISODE = /\bs\d{1,2}\s*[:.·-]?\s*e\d{1,3}\b|\bseason\s+\d|\bepisode\s+\d|\bstaffel\s+\d|\bfolge\s+\d|\bstagione\s+\d|\bepisodio\s+\d|\bsaison\s+\d|\btemporada\s+\d|full episode|ganze folge|episodio completo|épisode complet/i;
  const FILM = /full movie|ganzer film|film completo|film complet|full documentary|ganze doku/i;
  // Gaming and talk formats borrow episode words ("Folge 1", "Episode 12") but aren't shows.
  const NOT_SHOWS = /let'?s\s*play|gameplay|walkthrough|playthrough|podcast/i;
  // Sport sounds loud on purpose (crowds, goals), so it stays untouched. Tested on title and path.
  const SPORT = /\bre-?live\b|\bhighlights\b|sportschau|sportstudio|bundesliga|champions[- ]league|handball|fu(ß|ss)ball|formel[- ]1|formula[- ]1|\bnfl\b|\bnba\b|\bufc\b/i;
  // Live streams in the browser rarely report an endless duration (HLS/DASH show their DVR window), so the address helps.
  const LIVE_PATH = /\/live(-tv)?(\/|$|\s|\?)/i;
  const PATH = /\/(watch|player|play|movie|movies|film|filme|films|serie|series|serien|show|shows|tv|episode|video)s?(\/|$|\?|-)/i;

  function serviceFor(host, path) {
    const s = host + (path || '');
    const hit = SERVICES.find(([re]) => re.test(s));
    return hit ? hit[1] : null;
  }

  // facts: host, path, title, duration (s; Infinity or a /live address = live, NaN = not known), protectedStream,
  //        width, height, rule ('always' | 'never' | undefined), where, minMinutes
  function judge(f) {
    const host = String(f.host || '').toLowerCase().replace(/^www\./, '');
    const no = (reason) => ({ match: false, reason, service: null });
    const yes = (reason, service) => ({ match: true, reason, service });
    if (f.rule === 'never') return no('Turned off on this site');
    const service = serviceFor(host, f.path);
    if (f.rule === 'always') return yes('Always on here', service);
    if (f.where === 'all') return yes('Every video', service);
    if (NOT_FILMS.test(host)) return no('Not a movie site');
    const d = f.duration;
    if (Number.isNaN(d) || d === undefined || d === 0) return no('Waiting for the video');
    const small = f.width > 0 && (f.width < 280 || f.height < 150);
    const live = d === Infinity || LIVE_PATH.test(f.path || '');
    const min = d / 60;
    const title = f.title || '';
    if (SPORT.test(title + ' ' + (f.path || ''))) return no('Sport');
    const episode = EPISODE.test(title);
    const film = FILM.test(title);
    const titled = episode || film;
    const server = SERVER_APPS.some((re) => re.test(title));
    let score = 0;
    if (service) score += 50;
    if (server) score += 40;
    if (titled) score += 30;
    if (NOT_SHOWS.test(title)) score -= 40;
    if (PATH.test(f.path || '')) score += 10;
    if (f.protectedStream) score += 30;
    if (live) score += service ? 10 : -20;
    else if (min >= 60) score += 50;
    else if (min >= f.minMinutes) score += 42;
    else if (min < 8) score -= 60; // trailers, previews, clips
    else if (!titled) score -= 30; // news pieces and extras between 8 min and the shortest show
    if (MIXED.test(host)) score -= 28;
    if (small) score -= 60;
    if (score < 50) return no(min < 8 && !live ? 'Short clip' : small ? 'Small preview' : 'Doesn\'t look like a movie or show');
    const kind = live ? 'Live TV' : film ? 'Movie' : episode || (min < 70 && min >= 8) ? 'Show' : 'Movie';
    const len = live ? '' : `, ${min >= 60 ? Math.floor(min / 60) + ' h ' : ''}${Math.round(min % 60)} min`;
    return yes(kind + len, service);
  }

  root.BaluaudioSpotter = { judge, serviceFor };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.BaluaudioSpotter;
})(globalThis);
