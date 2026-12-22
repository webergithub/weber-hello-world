// 重点媒体目录：各国主流新闻媒体、行业媒体（航空 / 机场、ICT）与国际通讯社 / 财经媒体。
// 用途：按任务的国家、语言与跟踪词，生成“限定这些媒体站点”的新闻检索（Google 新闻 site: 检索），
// 补上 AI 建议遗漏、或首页抓取找不到的相关报道。只列域名（稳定），不依赖各站 RSS 地址。
// 每个分组：key、名称、类别、语言、站点 [名称, 域名]。国家分组的键为 ISO 3166-1 两位代码。

const g = (label, category, lang, sites) => ({ label, category, lang, sites: sites.map(([name, domain]) => ({ name, domain })) });

export const NATIONAL = {
  TR: [
    g('土耳其主流媒体', '国家主流媒体', 'tr', [['Anadolu Ajansı', 'aa.com.tr'], ['Hürriyet', 'hurriyet.com.tr'], ['Sabah', 'sabah.com.tr'], ['Milliyet', 'milliyet.com.tr'], ['Sözcü', 'sozcu.com.tr'], ['NTV', 'ntv.com.tr'], ['Habertürk', 'haberturk.com'], ['CNN Türk', 'cnnturk.com'], ['TRT Haber', 'trthaber.com'], ['Dünya', 'dunya.com']]),
    g('土耳其英文媒体', '国家主流媒体', 'en', [['Daily Sabah', 'dailysabah.com'], ['Hürriyet Daily News', 'hurriyetdailynews.com'], ['TRT World', 'trtworld.com'], ['Türkiye Today', 'turkiyetoday.com']]),
    g('土耳其航空行业媒体', '行业媒体', 'tr', [['AirportHaber', 'airporthaber.com'], ['AirlineHaber', 'airlinehaber.com'], ['Havayolu 101', 'havayolu101.com']]),
  ],
  CN: [
    g('中国主流媒体', '国家主流媒体', 'zh', [['新华网', 'xinhuanet.com'], ['人民网', 'people.com.cn'], ['央视网', 'cctv.com'], ['中国新闻网', 'chinanews.com.cn'], ['澎湃新闻', 'thepaper.cn'], ['财新', 'caixin.com'], ['第一财经', 'yicai.com'], ['21世纪经济报道', '21jingji.com']]),
    g('中国民航行业媒体', '行业媒体', 'zh', [['中国民航网', 'caacnews.com.cn'], ['民航资源网', 'carnoc.com'], ['航空产业网', 'chinaerospace.com'], ['民航局', 'caac.gov.cn']]),
    g('中国 ICT 行业媒体', '行业媒体', 'zh', [['C114 通信网', 'c114.com.cn'], ['36氪', '36kr.com'], ['IT之家', 'ithome.com'], ['通信世界网', 'cww.net.cn'], ['钛媒体', 'tmtpost.com']]),
    g('中国英文媒体', '国家主流媒体', 'en', [['China Daily', 'chinadaily.com.cn'], ['CGTN', 'cgtn.com'], ['Global Times', 'globaltimes.cn'], ['SCMP', 'scmp.com']]),
  ],
  HK: [g('香港主流媒体', '国家主流媒体', 'en', [['SCMP', 'scmp.com'], ['The Standard', 'thestandard.com.hk'], ['RTHK', 'rthk.hk']])],
  US: [g('美国主流媒体', '国家主流媒体', 'en', [['The New York Times', 'nytimes.com'], ['The Washington Post', 'washingtonpost.com'], ['The Wall Street Journal', 'wsj.com'], ['USA Today', 'usatoday.com'], ['CNBC', 'cnbc.com'], ['CNN', 'cnn.com']])],
  GB: [g('英国主流媒体', '国家主流媒体', 'en', [['BBC', 'bbc.co.uk'], ['The Guardian', 'theguardian.com'], ['Financial Times', 'ft.com'], ['The Telegraph', 'telegraph.co.uk'], ['The Independent', 'independent.co.uk'], ['The Times', 'thetimes.co.uk']])],
  DE: [
    g('德国主流媒体', '国家主流媒体', 'de', [['Der Spiegel', 'spiegel.de'], ['FAZ', 'faz.net'], ['Süddeutsche Zeitung', 'sueddeutsche.de'], ['Handelsblatt', 'handelsblatt.com'], ['Die Welt', 'welt.de'], ['Tagesschau', 'tagesschau.de']]),
    g('德国航空行业媒体', '行业媒体', 'de', [['aero.de', 'aero.de'], ['airliners.de', 'airliners.de'], ['aerotelegraph', 'aerotelegraph.com']]),
  ],
  FR: [
    g('法国主流媒体', '国家主流媒体', 'fr', [['Le Monde', 'lemonde.fr'], ['Le Figaro', 'lefigaro.fr'], ['Les Echos', 'lesechos.fr'], ['Libération', 'liberation.fr'], ['franceinfo', 'francetvinfo.fr'], ['La Tribune', 'latribune.fr']]),
    g('法国航空行业媒体', '行业媒体', 'fr', [['Air Journal', 'air-journal.fr'], ['Air & Cosmos', 'air-cosmos.com'], ['Journal de l’Aviation', 'journal-aviation.com']]),
  ],
  ES: [
    g('西班牙主流媒体', '国家主流媒体', 'es', [['El País', 'elpais.com'], ['El Mundo', 'elmundo.es'], ['ABC', 'abc.es'], ['La Vanguardia', 'lavanguardia.com'], ['Expansión', 'expansion.com'], ['Europa Press', 'europapress.es']]),
    g('西班牙航空 / 旅游行业媒体', '行业媒体', 'es', [['Preferente', 'preferente.com'], ['Hosteltur', 'hosteltur.com'], ['Aviación Digital', 'aviaciondigital.com']]),
  ],
  IT: [g('意大利主流媒体', '国家主流媒体', 'it', [['Corriere della Sera', 'corriere.it'], ['la Repubblica', 'repubblica.it'], ['Il Sole 24 Ore', 'ilsole24ore.com'], ['ANSA', 'ansa.it']])],
  NL: [g('荷兰主流媒体', '国家主流媒体', 'nl', [['NOS', 'nos.nl'], ['De Telegraaf', 'telegraaf.nl'], ['NRC', 'nrc.nl'], ['de Volkskrant', 'volkskrant.nl'], ['Het Financieele Dagblad', 'fd.nl']])],
  RU: [g('俄罗斯主流媒体', '国家主流媒体', 'ru', [['ТАСС', 'tass.ru'], ['РИА Новости', 'ria.ru'], ['РБК', 'rbc.ru'], ['Коммерсантъ', 'kommersant.ru'], ['Интерфакс', 'interfax.ru']])],
  AE: [g('阿联酋主流媒体', '国家主流媒体', 'en', [['The National', 'thenationalnews.com'], ['Gulf News', 'gulfnews.com'], ['Khaleej Times', 'khaleejtimes.com'], ['WAM', 'wam.ae'], ['Arabian Business', 'arabianbusiness.com']])],
  SA: [g('沙特主流媒体', '国家主流媒体', 'en', [['Arab News', 'arabnews.com'], ['Saudi Gazette', 'saudigazette.com.sa'], ['Saudi Press Agency', 'spa.gov.sa'], ['Argaam', 'argaam.com']])],
  QA: [g('卡塔尔主流媒体', '国家主流媒体', 'en', [['The Peninsula', 'thepeninsulaqatar.com'], ['Gulf Times', 'gulf-times.com'], ['Al Jazeera', 'aljazeera.com'], ['QNA', 'qna.org.qa']])],
  EG: [g('埃及主流媒体', '国家主流媒体', 'en', [['Ahram Online', 'ahram.org.eg'], ['Egypt Today', 'egypttoday.com'], ['Egypt Independent', 'egyptindependent.com']])],
  SG: [g('新加坡主流媒体', '国家主流媒体', 'en', [['The Straits Times', 'straitstimes.com'], ['CNA', 'channelnewsasia.com'], ['The Business Times', 'businesstimes.com.sg']])],
  MY: [g('马来西亚主流媒体', '国家主流媒体', 'en', [['The Star', 'thestar.com.my'], ['New Straits Times', 'nst.com.my'], ['Malay Mail', 'malaymail.com'], ['Bernama', 'bernama.com']])],
  ID: [g('印尼主流媒体', '国家主流媒体', 'id', [['Kompas', 'kompas.com'], ['detikcom', 'detik.com'], ['Tempo', 'tempo.co'], ['Antara', 'antaranews.com'], ['CNBC Indonesia', 'cnbcindonesia.com']])],
  TH: [g('泰国主流媒体', '国家主流媒体', 'en', [['Bangkok Post', 'bangkokpost.com'], ['The Nation', 'nationthailand.com'], ['Khaosod English', 'khaosodenglish.com']])],
  VN: [g('越南主流媒体', '国家主流媒体', 'vi', [['VnExpress', 'vnexpress.net'], ['Tuổi Trẻ', 'tuoitre.vn'], ['Thanh Niên', 'thanhnien.vn'], ['Vietnam News', 'vietnamnews.vn']])],
  PH: [g('菲律宾主流媒体', '国家主流媒体', 'en', [['Inquirer', 'inquirer.net'], ['Philstar', 'philstar.com'], ['Rappler', 'rappler.com'], ['BusinessWorld', 'bworldonline.com']])],
  JP: [g('日本主流媒体', '国家主流媒体', 'ja', [['NHK', 'nhk.or.jp'], ['朝日新聞', 'asahi.com'], ['日本経済新聞', 'nikkei.com'], ['読売新聞', 'yomiuri.co.jp'], ['毎日新聞', 'mainichi.jp']]),
    g('日本英文媒体', '国家主流媒体', 'en', [['The Japan Times', 'japantimes.co.jp'], ['Nikkei Asia', 'asia.nikkei.com']])],
  KR: [g('韩国主流媒体', '国家主流媒体', 'ko', [['연합뉴스', 'yna.co.kr'], ['조선일보', 'chosun.com'], ['중앙일보', 'joongang.co.kr'], ['동아일보', 'donga.com'], ['매일경제', 'mk.co.kr']]),
    g('韩国英文媒体', '国家主流媒体', 'en', [['The Korea Herald', 'koreaherald.com'], ['The Korea Times', 'koreatimes.co.kr'], ['Yonhap (EN)', 'en.yna.co.kr']])],
  IN: [g('印度主流媒体', '国家主流媒体', 'en', [['The Times of India', 'timesofindia.indiatimes.com'], ['The Hindu', 'thehindu.com'], ['Hindustan Times', 'hindustantimes.com'], ['The Economic Times', 'economictimes.indiatimes.com'], ['Mint', 'livemint.com'], ['Business Standard', 'business-standard.com']])],
  PK: [g('巴基斯坦主流媒体', '国家主流媒体', 'en', [['Dawn', 'dawn.com'], ['The Express Tribune', 'tribune.com.pk'], ['The News', 'thenews.com.pk']])],
  AU: [g('澳大利亚主流媒体', '国家主流媒体', 'en', [['ABC News', 'abc.net.au'], ['The Sydney Morning Herald', 'smh.com.au'], ['The Australian', 'theaustralian.com.au'], ['AFR', 'afr.com']])],
  BR: [g('巴西主流媒体', '国家主流媒体', 'pt', [['g1 / Globo', 'globo.com'], ['Folha de S.Paulo', 'folha.uol.com.br'], ['Estadão', 'estadao.com.br'], ['Valor Econômico', 'valor.globo.com']])],
  MX: [g('墨西哥主流媒体', '国家主流媒体', 'es', [['El Universal', 'eluniversal.com.mx'], ['Milenio', 'milenio.com'], ['El Financiero', 'elfinanciero.com.mx'], ['Expansión MX', 'expansion.mx']])],
  CA: [g('加拿大主流媒体', '国家主流媒体', 'en', [['CBC', 'cbc.ca'], ['The Globe and Mail', 'theglobeandmail.com'], ['Toronto Star', 'thestar.com'], ['Financial Post', 'financialpost.com']])],
  KZ: [g('哈萨克斯坦主流媒体', '国家主流媒体', 'ru', [['Kazinform', 'inform.kz'], ['Tengrinews', 'tengrinews.kz'], ['The Astana Times', 'astanatimes.com']])],
  ET: [g('埃塞俄比亚主流媒体', '国家主流媒体', 'en', [['The Reporter', 'thereporterethiopia.com'], ['Addis Standard', 'addisstandard.com'], ['ENA', 'ena.et']])],
  KE: [g('肯尼亚主流媒体', '国家主流媒体', 'en', [['Nation', 'nation.africa'], ['The Standard', 'standardmedia.co.ke'], ['Business Daily', 'businessdailyafrica.com']])],
  ZA: [g('南非主流媒体', '国家主流媒体', 'en', [['News24', 'news24.com'], ['BusinessDay', 'businesslive.co.za'], ['IOL', 'iol.co.za'], ['Daily Maverick', 'dailymaverick.co.za']])],
  NG: [g('尼日利亚主流媒体', '国家主流媒体', 'en', [['Punch', 'punchng.com'], ['Vanguard', 'vanguardngr.com'], ['BusinessDay NG', 'businessday.ng'], ['Premium Times', 'premiumtimesng.com']])],
};

export const INDUSTRY = {
  aviation: g('国际航空行业媒体', '行业媒体', 'en', [['Simple Flying', 'simpleflying.com'], ['Aviation Week', 'aviationweek.com'], ['FlightGlobal', 'flightglobal.com'], ['Routes', 'routesonline.com'], ['ch-aviation', 'ch-aviation.com'], ['AeroTime', 'aerotime.aero'], ['Airways Magazine', 'airwaysmag.com'], ['CAPA', 'centreforaviation.com'], ['Aviation A2Z', 'aviationa2z.com'], ['Air Cargo News', 'aircargonews.net']]),
  airports: g('国际机场与航空 IT 媒体', '行业媒体', 'en', [['International Airport Review', 'internationalairportreview.com'], ['Airport Technology', 'airport-technology.com'], ['Future Travel Experience', 'futuretravelexperience.com'], ['Passenger Terminal Today', 'passengerterminaltoday.com'], ['Airport World', 'airport-world.com'], ['Aviation Business News', 'aviationbusinessnews.com'], ['Runway Girl Network', 'runwaygirlnetwork.com'], ['Skift', 'skift.com']]),
  ict: g('国际 ICT 行业媒体', '行业媒体', 'en', [['TechCrunch', 'techcrunch.com'], ['ZDNET', 'zdnet.com'], ['The Register', 'theregister.com'], ['Computer Weekly', 'computerweekly.com'], ['CIO', 'cio.com'], ['Data Center Dynamics', 'datacenterdynamics.com'], ['SDxCentral', 'sdxcentral.com'], ['Light Reading', 'lightreading.com'], ['TelecomTV', 'telecomtv.com'], ['Network World', 'networkworld.com']]),
};

export const INTERNATIONAL = g('国际通讯社与财经媒体', '国际媒体', 'en', [['Reuters', 'reuters.com'], ['AP News', 'apnews.com'], ['Bloomberg', 'bloomberg.com'], ['AFP', 'afp.com'], ['Financial Times', 'ft.com'], ['CNBC', 'cnbc.com'], ['BBC', 'bbc.com'], ['Al Jazeera', 'aljazeera.com']]);

/** 某任务适用的媒体分组（国家分组按国家代码；行业与国际分组对所有任务适用）。 */
export function mediaGroupsFor(countryCode) {
  const cc = String(countryCode || '').toUpperCase();
  const out = [];
  (NATIONAL[cc] || []).forEach((x, i) => out.push({ key: `nat:${cc}:${i}`, ...x }));
  for (const [k, x] of Object.entries(INDUSTRY)) out.push({ key: `ind:${k}`, ...x });
  out.push({ key: 'intl', ...INTERNATIONAL });
  return out;
}
export const groupByKey = (key) => {
  if (key === 'intl') return { key, ...INTERNATIONAL };
  const [kind, a, b] = key.split(':');
  if (kind === 'ind' && INDUSTRY[a]) return { key, ...INDUSTRY[a] };
  if (kind === 'nat' && NATIONAL[a]?.[Number(b)]) return { key, ...NATIONAL[a][Number(b)] };
  return null;
};
export const countriesWithMedia = () => Object.keys(NATIONAL);

// country of a task, as stored by the term wizard: "土耳其（TR）"; plain names are recognised too
const NAMES = {
  TR: ['土耳其', 'turkey', 'türkiye', 'turkiye'], CN: ['中国', 'china', '中国大陆'], HK: ['香港', 'hong kong'], US: ['美国', 'united states', 'usa'], GB: ['英国', 'united kingdom', 'uk', 'britain'],
  DE: ['德国', 'germany', 'deutschland'], FR: ['法国', 'france'], ES: ['西班牙', 'spain', 'españa'], IT: ['意大利', 'italy'], NL: ['荷兰', 'netherlands'], RU: ['俄罗斯', 'russia'],
  AE: ['阿联酋', 'uae', 'united arab emirates', '阿拉伯联合酋长国'], SA: ['沙特', '沙特阿拉伯', 'saudi arabia'], QA: ['卡塔尔', 'qatar'], EG: ['埃及', 'egypt'], SG: ['新加坡', 'singapore'],
  MY: ['马来西亚', 'malaysia'], ID: ['印度尼西亚', '印尼', 'indonesia'], TH: ['泰国', 'thailand'], VN: ['越南', 'vietnam', 'viet nam'], PH: ['菲律宾', 'philippines'], JP: ['日本', 'japan'],
  KR: ['韩国', 'south korea', 'korea'], IN: ['印度', 'india'], PK: ['巴基斯坦', 'pakistan'], AU: ['澳大利亚', 'australia'], BR: ['巴西', 'brazil'], MX: ['墨西哥', 'mexico'], CA: ['加拿大', 'canada'],
  KZ: ['哈萨克斯坦', 'kazakhstan'], ET: ['埃塞俄比亚', 'ethiopia'], KE: ['肯尼亚', 'kenya'], ZA: ['南非', 'south africa'], NG: ['尼日利亚', 'nigeria'],
};
export function countryCodeOf(country) {
  const s = String(country || '').trim(); if (!s) return '';
  const m = s.match(/[（(]\s*([A-Za-z]{2})\s*[)）]/); if (m) return m[1].toUpperCase();
  if (/^[A-Za-z]{2}$/.test(s)) return s.toUpperCase();
  const low = s.toLowerCase();
  for (const [cc, names] of Object.entries(NAMES)) if (names.some((n) => low.includes(n))) return cc;
  return '';
}
