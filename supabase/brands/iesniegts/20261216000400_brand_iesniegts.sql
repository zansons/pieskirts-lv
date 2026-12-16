-- Brand data: Iesniegts (publiskie iepirkumi). Apply ONLY to the iesniegts-portal project, after migrations 1 and 2.
-- Kept outside supabase/migrations/ so the Piešķirts migration set and the local Piešķirts tests stay unchanged.
-- Stages: SPEC 4.6 (Iesniegts). Checklist templates: SPEC 10 item 8 (full tender, EVIPD plus qualification)
-- and the monitoring subscription; document list from /workspace/iepirkumi/contract_template.md 1.2 and 2.1.
-- Texts self reviewed 16.12.2026 (Levi) against /workspace/iepirkumi contract_template.md, rules.md and client requirements notes.

insert into public.stages (code, label_lv, sort, side) values
  ('pieteikums',      'Pieteikums saņemts', 1, false),
  ('atbilstiba',      'Iepirkuma izvēle un pārbaude', 2, false),
  ('materiali',       'Materiālu vākšana', 3, false),
  ('gatavosana',      'Dokumentu sagatavošana', 4, false),
  ('parbaude',        'Jūsu pārbaude un paraksts', 5, false),
  ('klients_iesniedz','Jūs iesniedzat EIS', 6, false),
  ('rezultats',       'Rezultāts', 7, false),
  ('pabeigts',        'Pabeigts', 8, false),
  ('aptur',           'Apturēts (gaidām jūs)', 90, true),
  ('atteikts',        'Slēgts (nav turpināts)', 91, true)
on conflict (code) do update set label_lv = excluded.label_lv, sort = excluded.sort, side = excluded.side;

insert into public.requirement_templates (template_code, code, label_lv, help_lv, kind, required, sort) values
  -- EVIPD un kvalifikācijas dokumentu pakete
  ('tender_espd', 'ligums', 'Parakstīts līgums', 'Pakalpojuma līgums (zīmols Iesniegts), parakstīts ar drošu elektronisko parakstu vai ieskenēts.', 'file', true, 10),
  ('tender_espd', 'iepirkuma_dokumenti', 'Iepirkuma nolikums un pielikumi', 'Parasti iepirkuma dokumentus lejupielādējam no EIS paši. Augšupielādējiet tos tikai tad, ja tie nav publiski pieejami.', 'file', false, 20),
  ('tender_espd', 'pieredze', 'Pieredzes saraksts un atsauksmes', 'Līdzīgu līgumu saraksts ar pasūtītājiem, summām un izpildes laiku, kā arī pasūtītāju atsauksmes vai nodošanas dokumenti, ja nolikums tos prasa.', 'file', true, 30),
  ('tender_espd', 'specialisti', 'Speciālistu CV un kvalifikācijas dokumenti', 'CV, izglītības dokumentu kopijas, sertifikāti un speciālistu apliecinājumi par dalību līguma izpildē, ja nolikums tos prasa.', 'file', false, 40),
  ('tender_espd', 'finansu_dati', 'Finanšu dati', 'Gada pārskati vai izziņa par apgrozījumu nolikumā norādītajā periodā un jomā, ja nolikums to prasa.', 'file', false, 50),
  ('tender_espd', 'registri', 'Apliecinājumi un reģistru izziņas', 'Apliecinājumi vai izziņas, ko prasa nolikums, piemēram, par reģistrāciju profesionālajā reģistrā.', 'file', false, 60),
  ('tender_espd', 'partneri', 'Partneru vai apakšuzņēmēju dati', 'Tikai tad, ja piedalāties ar partneriem vai balstāties uz citu personu iespējām.', 'file', false, 70),
  -- Pilns piedāvājums: EVIPD, kvalifikācija, tehniskais un finanšu piedāvājums
  ('tender_full', 'ligums', 'Parakstīts līgums', 'Pakalpojuma līgums (zīmols Iesniegts), parakstīts ar drošu elektronisko parakstu vai ieskenēts.', 'file', true, 10),
  ('tender_full', 'iepirkuma_dokumenti', 'Iepirkuma nolikums un pielikumi', 'Parasti iepirkuma dokumentus lejupielādējam no EIS paši. Augšupielādējiet tos tikai tad, ja tie nav publiski pieejami.', 'file', false, 20),
  ('tender_full', 'pieredze', 'Pieredzes saraksts un atsauksmes', 'Līdzīgu līgumu saraksts ar pasūtītājiem, summām un izpildes laiku, kā arī pasūtītāju atsauksmes vai nodošanas dokumenti, ja nolikums tos prasa.', 'file', true, 30),
  ('tender_full', 'specialisti', 'Speciālistu CV un kvalifikācijas dokumenti', 'CV, izglītības dokumentu kopijas, sertifikāti un speciālistu apliecinājumi par dalību līguma izpildē, ja nolikums tos prasa.', 'file', false, 40),
  ('tender_full', 'finansu_dati', 'Finanšu dati', 'Gada pārskati vai izziņa par apgrozījumu nolikumā norādītajā periodā un jomā, ja nolikums to prasa.', 'file', false, 50),
  ('tender_full', 'tehniskais_apraksts', 'Tehniskā piedāvājuma izejas dati', 'Produktu, pakalpojumu vai darbu apraksts, tehniskās lapas, sertifikāti un cita informācija tehniskajam piedāvājumam.', 'file', true, 60),
  ('tender_full', 'cenu_forma', 'Aizpildīta finanšu piedāvājuma forma', 'Cenu nosakāt jūs. Ja forma vēl nav aizpildīta, augšupielādējiet tukšo formu un cenas ierakstiet vēlāk.', 'file', false, 70),
  ('tender_full', 'partneri', 'Partneru vai apakšuzņēmēju dati', 'Tikai tad, ja piedalāties ar partneriem vai balstāties uz citu personu iespējām.', 'file', false, 80),
  -- Iepirkumu uzraudzības abonements
  ('monitoring', 'ligums', 'Parakstīts līgums', 'Līgums par iepirkumu uzraudzības abonementu (zīmols Iesniegts), ja tas ir noslēgts.', 'file', false, 10),
  ('monitoring', 'darbibas_jomas', 'Darbības jomas un CPV kodi', 'Aprakstiet, kādus pakalpojumus, preces vai būvdarbus piedāvājat, un norādiet CPV kodus, ja tos zināt.', 'text', true, 20),
  ('monitoring', 'regioni', 'Reģioni un pasūtītāji', 'Kur vēlaties strādāt un kuri pasūtītāji jūs interesē.', 'text', false, 30),
  ('monitoring', 'profils', 'Uzņēmuma profils', 'Īss uzņēmuma apraksts, pieredze un sertifikāti, lai atlasītu piemērotus iepirkumus.', 'file', false, 40)
on conflict (template_code, code) do update set label_lv = excluded.label_lv, help_lv = excluded.help_lv,
  kind = excluded.kind, required = excluded.required, sort = excluded.sort;
