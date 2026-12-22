/* ═══════════════════════════════════════════════════════════════════════
   NKOYI — Event Type Classifier
   ═══════════════════════════════════════════════════════════════════════

   A weighted-evidence classifier over trilingual cue phrases, with actor
   and casualty priors layered on top. No training data required, which
   matters: there is no labelled Lingala conflict corpus to fine-tune on,
   and a rules model is auditable — an analyst can be shown exactly which
   phrase drove a classification and override it.

   The classifier returns a ranked distribution, not a single label. The
   triage UI shows the runner-up so the analyst can reclassify in one
   keystroke instead of retyping.
   ═══════════════════════════════════════════════════════════════════════ */

import type { EventType } from './schema';
import { foldKey } from './gazetteer';
import { findCue } from './cues';
import { areOpposed, actorByName } from './actors';
import type { Extraction } from './extract';

interface Rule {
  type: EventType;
  /** Weight per matched cue. Strong, unambiguous cues score higher. */
  w: number;
  cues: string[];
  /** The cue is ambiguous on its own and counts only in this context:
   *  "progression" of a column or of a vaccine campaign, a "site minier"
   *  in an accident or in an investment story. */
  needs?: 'armed' | 'harm';
}

/* Cues are accent-folded and matched on whole words — see cues.ts. */
const RULES: Rule[] = [
  { type: 'armed_clash', w: 3.0, cues: [
    '=affrontements', '=affrontement', 'accrochage', '=combats', 'combat entre', 'echange de tirs',
    'attaque contre les positions', 'reprise des hostilites', 'reprise des combats',
    'ligne de front', 'incursion', 'embuscade',
    'mapigano', 'mapambano', 'vita vya', 'vita kati', 'kupigana',
    'bitumba', 'etumba',
    'clash', 'clashes', 'firefight', '=fighting', 'ambush', 'ambushed',
  ]},
  { type: 'armed_clash', w: 2.2, needs: 'armed', cues: [
    'offensive', 'contre offensive', 'attaque', 'attaquent', 'attaquer', 'assaut', 'raid', 'repousse', 'hostilite',
    'attack', 'attacked', 'violence armee', 'affrontent',
  ]},
  { type: 'armed_clash', w: 1.2, cues: ['=tirs', 'coup de feu', '=balles', 'risasi', 'gunfire', 'crepitement'] },

  { type: 'shelling', w: 3.5, cues: [
    '=obus', 'bombardement', 'bombarde', 'mortier', 'roquette', 'artillerie',
    'bombe est tombee', 'shelling', 'shelled', 'mabomu', 'kombora',
  ]},
  { type: 'airstrike', w: 3.5, cues: [
    'frappe aerienne', 'raid aerien', 'avion de chasse', 'sukhoi', 'bombardement aerien',
    'helicoptere de combat', 'airstrike', 'air strike', 'ndege za kivita',
  ]},
  { type: 'drone_strike', w: 3.8, cues: [
    'frappe de drone', 'frappe par drone', 'drone arme', 'attaque de drone', 'attaque par drone', 'attaque aux drones',
    'drone strike', 'drone attack', 'drone kamikaze', 'uav strike',
  ]},
  { type: 'ied', w: 3.5, cues: [
    'engin explosif', '=eei', '=ied', 'mine artisanale', 'bombe artisanale', 'mine antipersonnel',
    'explosion d une bombe', 'attentat a la bombe', 'kifaa cha kulipuka',
    'bombe a explose', 'engin a explose', 'grenade', 'deflagration', 'petrol bomb',
  ]},

  { type: 'massacre', w: 3.8, cues: [
    'massacre', 'massacred', 'wave of killings', 'tuerie', 'carnage', 'exaction massive',
    'dizaines de civils tues', 'mauaji', 'koboma bato',
  ]},
  { type: 'abduction', w: 3.5, cues: [
    '=enlevement', '=enlevements', '=enleves', '=enlevees', 'ete enleve', 'ete enlevee', 'kidnapping', 'kidnappe', '=rapt', '=rapts',
    'pris en otage', '=otages', '=otage', 'disparition forcee', 'abducted', 'abduction', 'kidnapped',
    'utekaji', 'wametekwa', 'kutekwa nyara',
  ]},
  { type: 'sexual_violence', w: 3.8, cues: [
    '=viol', '=viols', '=violee', '=violees', 'violence sexuelle', 'agression sexuelle', 'exploitation sexuelle',
    'violence basee sur le genre', 'ubakaji', 'kubakwa', '=rape', '=raped', 'sexual violence',
  ]},
  { type: 'looting', w: 2.8, cues: [
    'pillage', '=pille', '=pilles', '=pillees', '=pillent', 'saccage', 'vol de betail', 'vol a main armee', 'razzia',
    'ete depouilles', 'agresses et depouilles', 'depouilles de leurs', 'braquage', 'cambriolage',
    'uporaji', 'wizi', 'kupora', 'looting', 'looted',
  ]},
  { type: 'arson', w: 3.0, cues: [
    'incendie criminel', 'maison brulee', 'maison incendiee', 'case brulee', 'case incendiee', 'village brule', 'village incendie',
    'mise a feu', 'kwa moto', 'kuchoma', 'walichoma', 'houses burned', 'torched',
  ]},
  { type: 'arson', w: 2.2, needs: 'armed', cues: ['incendie', 'incendient', 'reduit en cendres', 'burned'] },
  { type: 'displacement', w: 3.0, cues: [
    'deplacement de population', 'deplacement massif', 'deplacement force', '=deplaces', '=deplacees', 'exode',
    '=fuient', 'ont fui', 'refugie', 'vague de deplacement',
    'wakimbizi', 'wamekimbia', 'kukimbia', 'bakimi', 'displacement', 'displaced', '=fled', 'refugee',
  ]},
  { type: 'roadblock', w: 3.0, cues: [
    'barriere illegale', 'barrage routier', 'poste de peage illegal',
    'taxation illegale', 'taxe illegale', 'droit d entree', 'imposent des taxes', 'rancon', 'rancons', 'racket', 'tracasserie',
    'kizuizi', 'barabara imefungwa', 'roadblock', 'checkpoint illegal',
  ]},
  { type: 'roadblock', w: 2.4, needs: 'armed', cues: ['barriere', 'checkpoint'] },
  { type: 'mine_incident', w: 3.2, cues: ['eboulement dans une mine', 'effondrement d une mine', 'effondrement d un puits', 'mine collapse'] },
  { type: 'mine_incident', w: 3.0, needs: 'harm', cues: [
    'carre minier', 'site minier', 'exploitation miniere', 'creuseur', 'exploitant artisanal',
    'coltan', 'cassiterite', 'or artisanal', 'puits d or', 'mine d or', 'site d exploitation',
    'machimbo', 'wachimbaji', 'mining site', 'miners',
  ]},
  { type: 'protest', w: 2.8, cues: [
    'manifestation', 'manifestant', 'marche pacifique', 'marche de colere', 'ville morte',
    'sit in', 'grogne', 'protestation', 'maandamano', '=protest', '=protests', 'protesters', 'demonstrators',
  ]},
  { type: 'arrest', w: 2.5, cues: [
    'arrestation', '=arretes', '=arretees', 'ete arrete', 'ete arretee', '=interpelles', '=interpellees', 'ete interpelle', 'ete interpellee', 'apprehendes',
    'garde a vue', 'ecroue', 'aux arrets', 'kukamatwa', 'amekamatwa', '=arrested',
  ]},
  { type: 'comms_blackout', w: 3.5, cues: [
    'coupure de reseau', 'coupure du reseau', 'reseau coupe', 'panne de reseau', 'internet coupe',
    'perturbation du reseau', 'perturbation des reseaux',
    'coupure d internet', 'coupure internet', 'sans reseau', 'antenne detruite',
    'hakuna mtandao', 'network outage', 'internet shutdown', 'communications blackout',
  ]},
  { type: 'troop_movement', w: 2.6, needs: 'armed', cues: [
    'renfort', 'deploiement', 'progression', 'repli', 'retrait des troupes', 'positionnement',
    'reinforcement', 'troop movement', '=deploye', 'deployes', 'retrait', 'sous controle', 'sous le controle',
    'reprennent le controle', 'reprend le controle', 's emparent', 's empare', 'signalement de',
  ]},
  { type: 'troop_movement', w: 2.6, cues: ['colonne militaire', 'convoi militaire', 'wanajeshi wamefika', 'kupelekwa'] },
  { type: 'humanitarian_access', w: 2.8, cues: [
    'acces humanitaire', 'convoi humanitaire', 'aide humanitaire bloquee',
    'suspension des activites', 'ong suspend', 'corridor humanitaire', 'treve humanitaire',
    'msaada wa kibinadamu', 'humanitarian access', 'humanitarian truce',
  ]},
  { type: 'thermal_anomaly', w: 4.0, cues: ['anomalie thermique', 'point chaud viirs', 'thermal anomaly'] },
];

/** Context that makes an ambiguous cue about armed force. */
const ARMED_CONTEXT = [
  'homme arme', 'groupe arme', 'bande armee', 'milice', 'milicien', 'rebelle', 'rebellion', 'combattant', 'assaillant',
  'soldat', '=militaire', '=militaires', 'troupes', '=armee', 'jihadiste', 'djihadiste', 'terroriste', 'mai mai', 'frn',
  'bandit', 'armed men', 'armed group', 'gunmen', 'militia', 'rebels', 'soldiers', 'troops', 'waasi', 'wanajeshi', 'askari',
];
const HARM_CONTEXT = [
  '=mort', '=morts', '=mortes', '=meurent', '=tue', '=tues', '=tuee', '=tuees', '=perdu la vie', 'decede', 'blesse', 'cadavre',
  'eboulement', 'effondrement', 'attaque', 'conflit', 'affrontement', 'killed', 'dead', 'injured', 'wamekufa', 'bakufi',
];
/** Words that make a report about security even when no event type fits. */
const SECURITY_CONTEXT = [
  'insecurite', 'attaque', 'menace', 'assassinat', 'assassine', 'meurtre', 'violence', 'cessez le feu', 'securitaire',
  'criminalite', 'conflit', 'psychose', 'couvre feu', '=combats', 'affrontement', 'rebelle', 'milicien', 'groupe arme', 'accalmie',
   'insecurity', 'attack', 'ceasefire', 'conflict',
];

/** Cues that suppress a type even when its own cues fire. "Le calme est
 *  revenu après les affrontements" is a situation report, not a clash. */
const SUPPRESSORS: { type: EventType; cues: string[] }[] = [
  { type: 'armed_clash', cues: [
    'calme est revenu', 'accalmie', 'aucun affrontement', 'situation calme', 'retour au calme', 'retour progressif au calme',
    'ans apres', 'entre eleves', 'entre etudiants', 'entre supporters', 'offensive diplomatique', 'crise cardiaque', 'cyberattaque',
  ] },
  { type: 'massacre', cues: ['ans apres', 'commemoration'] },
  // Campaigns and advocacy about violence are not incidents of it.
  { type: 'sexual_violence', cues: ['16 jours d activisme', '16 days of activism', 'campagne', 'sensibilise', 'plaident', 'plaidoyer', 'appelle', 'lutte contre'] },
  { type: 'displacement', cues: ['retour des deplaces', 'sont rentres', 'retour volontaire', 'rapatriement', 'repatriation'] },
  { type: 'protest', cues: ['manifestation sportive', 'manifestation culturelle', 'manifestation scientifique'] },
  { type: 'abduction', cues: ['enlevement des ordures', 'enlevement des immondices', 'enlevement des dechets'] },
];

/* Headlines the Congolese press runs in volume that share a verb with
   conflict reporting but are not security incidents: sport, culture,
   markets. When one fires and the report carries no hard signal, every
   violent-type score is collapsed so the item classifies as `unknown`
   rather than being dressed up as a clash. */
const OFF_TOPIC = [
  'ligue 1', 'ligue 2', 'linafoot', 'vodacom ligue', 'championnat', 'football', 'footballeur',
  '=stade', 'coupe du congo', 'coupe du monde', '=can 2', 'leopards', 'mazembe', 'don bosco', 'lupopo', 'daring',
  'basketball', 'handball', 'athletisme', 'sportif', 'selection nationale', 'fifa',
  'concert', 'festival', 'musique', 'artiste', 'cinema', '=miss', 'rumba', '=album',
  'championne', 'champion', '=match', 'buteur', 'victoire face',
];
/* An epidemic's death toll is not a massacre. */
const EPIDEMIC = ['ebola', 'cholera', 'rougeole', 'mpox', 'epidemie', 'paludisme', 'outbreak', 'measles'];

/* Press digests and statistical documents describe a period or other
   people's articles, not an incident. */
const NOT_AN_INCIDENT = [
  'revue de presse', 'caricature', 'statistique mensuelle', 'at a glance', '=en bref', 'situation report', 'rapport mensuel',
  'factsheet', 'fact sheet', 'determination du statut de refugie', 'voluntary repatriation', 'compte rendu de la reunion', 'policy brief',
  'refugies burundais au', 'refugies rwandais au', 'refugies sud soudanais au', 'refugies centrafricains au', 'monthly displacement report',
  'apercu des violations', 'apercu du monitoring',
];

const VIOLENT: EventType[] = [
  'armed_clash', 'shelling', 'airstrike', 'drone_strike', 'ied', 'abduction', 'massacre',
  'sexual_violence', 'looting', 'arson', 'troop_movement',
];

/* The collector joins headline and body with ". ". What a report is about
   is in its headline; the body also carries background and quotes. */
const HEADLINE_BOOST = 1.35;
const BODY_ONLY = 0.75;

export interface Classification {
  type: EventType;
  score: number;
  alts: { type: EventType; score: number }[];
  /** Cue phrases that fired, for the explainability panel. */
  evidence: string[];
}

/** Does a report concern security or population harm at all? Used to
 *  keep general news (prices, football, conferences) out of the incident
 *  picture instead of plotting it as an unclassified event. */
export function isSecurityRelevant(text: string, cls: Classification, ex?: Extraction): boolean {
  const f = foldKey(text);
  if (findCue(f, NOT_AN_INCIDENT)) return false;
  if (cls.type !== 'unknown') return true;
  if (findCue(f, OFF_TOPIC) || findCue(f, EPIDEMIC)) return false;
  const c = ex?.casualties;
  if (c && (c.fatalities || c.injured || c.abducted || c.displaced)) return true;
  return !!findCue(f, SECURITY_CONTEXT);
}

export function classifyEvent(text: string, ex?: Extraction): Classification {
  const f = foldKey(text);
  const cut = text.indexOf('. ');
  const headline = cut > 15 && cut < text.length - 2 ? foldKey(text.slice(0, cut)) : null;

  const scores = new Map<EventType, number>();
  const evidence: string[] = [];
  const cued = new Set<EventType>();
  const bump = (t: EventType, w: number) => scores.set(t, (scores.get(t) ?? 0) + w);

  const names = [...new Set((ex?.actors ?? []).map((a) => a.actor.name))];
  const armedActors = names.filter((n) => {
    const a = actorByName(n);
    return a && a.side !== 'civilian' && n !== 'PNC' && n !== 'ANR';
  });
  const armed = armedActors.length > 0 || !!findCue(f, ARMED_CONTEXT);
  const harm = !!findCue(f, HARM_CONTEXT);

  for (const rule of RULES) {
    if (rule.needs === 'armed' && !armed) continue;
    if (rule.needs === 'harm' && !harm) continue;
    // One hit per rule — don't let synonym stuffing inflate.
    const inHead = headline ? findCue(headline, rule.cues) : undefined;
    const cue = inHead ?? findCue(f, rule.cues);
    if (!cue) continue;
    bump(rule.type, rule.w * (headline ? (inHead ? HEADLINE_BOOST : BODY_ONLY) : 1));
    cued.add(rule.type);
    evidence.push(cue);
  }

  for (const s of SUPPRESSORS) {
    if (scores.has(s.type) && findCue(f, s.cues)) scores.set(s.type, scores.get(s.type)! * 0.15);
  }

  if (ex) {
    const { fatalities, abducted, displaced, injured } = ex.casualties;

    /* Deaths plus armed context reads as violence even when the text uses
       no cue word ("neuf civils tués par des miliciens"). */
    if (armed && fatalities) {
      const civilians = names.includes('Civils') || /(?:^| )(?:civils?|villageois|habitants|personnes) /.test(`${f} `);
      if (fatalities >= 8 && armedActors.length <= 1) bump('massacre', 1.9);
      if (fatalities >= 5 && civilians && armedActors.length <= 1) bump('massacre', 1.6);
      bump('armed_clash', 0.7);
    }
    if (abducted) bump('abduction', 1.6);
    if (displaced) bump('displacement', 1.4);

    /* Actor priors only *tilt* between readings the text already
       supports. They used to create one: any mention of "habitants" or
       "MONUSCO" became an event on its own. */
    if (scores.size) {
      for (const n of names) for (const t of actorByName(n)?.repertoire ?? []) {
        if (scores.has(t as EventType)) bump(t as EventType, 0.55);
      }
      if (scores.has('armed_clash')) {
        opposed: for (let i = 0; i < names.length; i++) {
          for (let j = i + 1; j < names.length; j++) {
            if (areOpposed(names[i], names[j])) { bump('armed_clash', 1.8); break opposed; }
          }
        }
      }
    }
  }

  /* Off-topic collapse, once every score is in. Sport and culture collide
     with armed groups by name: "TP Mazembe" the club matches "Mai-Mai
     Mazembe" the militia. A violence cue or a casualty count overrides. */
  const hardSignal = [...cued].some((t) => VIOLENT.includes(t))
    || !!(ex && (ex.casualties.fatalities || ex.casualties.abducted));
  if (!hardSignal && findCue(f, OFF_TOPIC)) for (const t of VIOLENT) scores.delete(t);

  /* A lone residue of a suppressed cue is not evidence of an event. */
  for (const [t, v] of scores) if (v < 1) scores.delete(t);

  if (!scores.size) {
    return { type: 'unknown', score: 0, alts: [], evidence: [] };
  }

  const ranked = [...scores.entries()]
    .map(([type, score]) => ({ type, score }))
    .sort((a, b) => b.score - a.score);

  /* Softmax-normalise so `score` reads as a probability the analyst can
     reason about, rather than an unbounded evidence sum. */
  const expd = ranked.map((r) => ({ ...r, e: Math.exp(r.score / 2) }));
  const z = expd.reduce((s, r) => s + r.e, 0);
  const norm = expd.map((r) => ({ type: r.type, score: r.e / z }));

  return {
    type: norm[0].type,
    score: norm[0].score,
    alts: norm.slice(1, 4),
    evidence: [...new Set(evidence)].slice(0, 6),
  };
}
