/* Headlines and openings taken from the reports the collector gathered in
   November and December 2026. Each one was misread by an earlier version
   of the engine; the expectation is what a reader would say. */

import { describe, it, expect } from 'vitest';
import { classifyEvent, isSecurityRelevant } from '@/lib/fusion/classify';
import { extract, resolveLocation } from '@/lib/fusion/extract';
import { provinceNamed, PLACES, haversineKm } from '@/lib/fusion/gazetteer';
import { hasCue } from '@/lib/fusion/cues';
import { cleanText, buildWire } from '../scripts/collect-lib.mjs';

const PUB = '2026-12-21T18:00:00Z'; // a Monday
const read = (t: string, at = PUB) => {
  const ex = extract(t, at);
  const cls = classifyEvent(t, ex);
  return { ex, cls, type: cls.type, relevant: isSecurityRelevant(t, cls, ex), place: resolveLocation(ex)?.place_name };
};

describe('cue matching', () => {
  it('matches words, not fragments', () => {
    expect(hasCue('regain de violence', '=viol')).toBe(false);
    expect(hasCue('le dernier bilan', '=nie')).toBe(false);
    expect(hasCue('des engins explosifs', 'engin explosif')).toBe(true);
  });
});

describe('classification', () => {
  it.each([
    'WHO chief warns of violence in DR Congo',
    'Kinshasa : le ministère soutient le général face aux intimidations visant les policiers. Des violations sont dénoncées',
    'Ebola en RDC : Tedros réitère son appel pour des trêves dans l’Est. La santé des populations souffre des violences',
  ])('does not read "violence" as sexual violence: %s', (t) => {
    expect(read(t).type).not.toBe('sexual_violence');
  });

  it('still recognises sexual violence', () => {
    expect(read('Lubero : 51 militaires jugés pour violences sexuelles présumées').type).toBe('sexual_violence');
    expect(read('Une jeune fille violée par des hommes armés à Rutshuru').type).toBe('sexual_violence');
  });

  it('does not create an event from an actor mention alone', () => {
    const r = read('Mercy Corps construit onze bornes fontaines pour les habitants de Masisi');
    expect(r.type).toBe('unknown');
    expect(r.relevant).toBe(false);
  });

  it('separates killings of civilians from clashes', () => {
    expect(read('Ituri : 11 civils tués dans une attaque attribuée à la CODECO à Djugu').type).toBe('massacre');
    expect(read('Violents combats entre les Wazalendo et les rebelles du FRN à Masisi').type).toBe('armed_clash');
  });

  it.each([
    'Les sénateurs interpellent le gouvernement sur l’état des routes',
    'DRC Gold Trading ambitionne de capter 50 tonnes d’or artisanal à l’horizon 2030',
    'Revue de presse : « Sud-Kivu, les combats reprennent »',
    'La FIFA annonce une Cité du football à Kinshasa',
  ])('sets general news aside: %s', (t) => {
    expect(read(t).relevant).toBe(false);
  });
});

describe('extraction', () => {
  it('does not turn ordinary words into places or armed groups', () => {
    const { ex } = read('Faire progresser la santé dans la zone de santé');
    expect(ex.places).toHaveLength(0);
    expect(ex.actors).toHaveLength(0);
  });

  it('knows the FRN as the successor of AFC/M23, and the CRP', () => {
    expect(read('Combats FARDC-FRN à Bunyakiri').ex.actors.map((a) => a.actor.name)).toContain('FRN (ex-AFC/M23)');
    expect(read('Le M23 avance').ex.actors[0].actor.name).toBe('FRN (ex-AFC/M23)');
    expect(read('La milice CRP active à Djugu').ex.actors[0].actor.name).toBe('CRP');
  });

  it('takes the place from the headline, not from the background', () => {
    expect(read('Près de 500 étudiants déplacés en détresse à Kisangani. Ils viennent de Goma, Walikale et Kalehe').place).toBe('Kisangani');
  });

  it('reads grouped numbers, collective numerals and skips dates', () => {
    expect(read('Plus de 65 000 nouveaux déplacés à Djugu').ex.casualties.displaced).toBe(65000);
    expect(read('Une dizaine de morts dans une attaque à Largu').ex.casualties.fatalities).toBe(10);
    expect(read('Le 18 décembre, tués par des miliciens').ex.casualties.fatalities).toBeUndefined();
  });

  it('does not count epidemic deaths as conflict deaths', () => {
    expect(read('Ebola dépasse les 13 000 cas et 6 500 morts').ex.casualties.fatalities).toBeUndefined();
    expect(read('Ebola : trois soignants tués à Beni').ex.casualties.fatalities).toBe(3);
  });

  it('does not see a denial in "dernier"', () => {
    expect(read('Le bilan du mois dernier à Kindu').ex.certainty).toBe('asserted');
    expect(read('Le général dément tout bombardement').ex.certainty).toBe('denied');
  });

  it('dates a report from the date it states', () => {
    expect(read('Combats ce lundi 21 décembre à Sange').ex.when?.iso.slice(0, 10)).toBe('2026-12-21');
    expect(read('Combats jeudi 17 décembre à Sange').ex.when?.iso.slice(0, 10)).toBe('2026-12-17');
    expect(read('Combats ce lundi à Sange').ex.when?.iso.slice(0, 10)).toBe('2026-12-21');
    expect(read('10 hommes arrêtés à Sange').ex.when).toBeNull();
  });
});

describe('gazetteer', () => {
  it.each([['Kanyabayonga', -0.70, 29.17], ['Luvungi', -2.86, 29.02], ['Minova', -1.71, 29.02]])('%s is where the map says', (n, lat, lon) => {
    const p = PLACES.find((x) => x.name === n)!;
    expect(haversineKm(p.lat, p.lon, lat, lon)).toBeLessThan(3);
  });
  it('names each place once', () => {
    expect(new Set(PLACES.map((p) => p.name)).size).toBe(PLACES.length);
  });
  it('finds the province when no settlement is named', () => {
    expect(provinceNamed('Ituri : neuf civils tués')).toBe('Ituri');
    expect(provinceNamed('Violence in North Kivu')).toBe('Nord-Kivu');
    expect(provinceNamed('Kasaï-Central : le gouvernement visé')).toBe('Kasaï-Central');
  });
});

describe('collector text and history', () => {
  it('drops CMS residue and photo captions, and is idempotent', () => {
    const a = cleanText('Des passagers dépouillés. Radio Okapi.Ph/ E. Elameji" /> Une dizaine de passagers');
    expect(a).toBe('Des passagers dépouillés. Une dizaine de passagers');
    const b = cleanText('Kabare : trois morts. Kabare : trois morts Image media PMaki lun 21/12/2026 - 21:49 Société Deux écoliers sont morts En savoir plus sur Kabare');
    expect(b).toBe('Kabare : trois morts. Deux écoliers sont morts');
    expect(cleanText(b)).toBe(b);
    expect(cleanText('Titre simple. Corps normal.')).toBe('Titre simple. Corps normal.');
  });
  it('keeps thirty days and prefers the fresh copy', () => {
    const now = Date.parse(PUB);
    const rec = (id: string, d: number, text = 'x') => ({ source_id: id, created_at: new Date(now - d * 864e5).toISOString(), text });
    const w = buildWire([[rec('a', 1, 'new')], [rec('a', 1, 'old'), rec('b', 20), rec('c', 40)]], { now });
    expect(w.map((r: { source_id: string }) => r.source_id)).toEqual(['a', 'b']);
    expect(w[0].text).toBe('new');
  });
});
