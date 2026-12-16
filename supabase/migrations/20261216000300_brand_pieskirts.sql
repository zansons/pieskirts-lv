-- Brand data: Piešķirts. For Iesniegts replace this file with the Iesniegts stages and templates (SPEC 4.6).
-- Stage labels and checklist texts validated 16.12.2026 against liaa.business.gov.lv (Levi, delegated by Žanis).

insert into public.stages (code, label_lv, sort, side) values
  ('pieteikums',  'Pieteikums saņemts', 1, false),
  ('atbilstiba',  'Atbilstības pārbaude', 2, false),
  ('ligums',      'Līgums un pilnvara', 3, false),
  ('dokumenti',   'Dokumentu vākšana', 4, false),
  ('gatavosana',  'Pieteikuma sagatavošana', 5, false),
  ('parbaude',    'Jūsu pārbaude', 6, false),
  ('iesniegts',   'Iesniegts iestādē', 7, false),
  ('izvertesana', 'Izvērtēšana', 8, false),
  ('lemums',      'Lēmums saņemts', 9, false),
  ('atskaites',   'Atskaites un maksājuma pieprasījumi', 10, false),
  ('pabeigts',    'Pabeigts', 11, false),
  ('aptur',       'Apturēts (gaidām jūs)', 90, true),
  ('atteikts',    'Slēgts (nav turpināts)', 91, true)
on conflict (code) do update set label_lv = excluded.label_lv, sort = excluded.sort, side = excluded.side;

insert into public.requirement_templates (template_code, code, label_lv, help_lv, kind, required, sort) values
  -- LIAA MVK eksporta atbalsta darbību plāns
  ('liaa_export_plan', 'ligums', 'Parakstīts sadarbības līgums', 'Līgums ar Piešķirts, parakstīts ar eParakstu vai ieskenēts.', 'file', true, 10),
  ('liaa_export_plan', 'mvk_deklaracija', 'MVK deklarācija', 'Aizpildīta MVK deklarācija (xlsx vai parakstīts edoc).', 'file', true, 20),
  ('liaa_export_plan', 'gada_parskats', 'Pēdējais gada pārskats', 'Pēdējā noslēgtā gada pārskats. Atbalsts gadā nepārsniedz 30 % no tā neto apgrozījuma.', 'file', true, 30),
  ('liaa_export_plan', 'rekini', 'Izmaksu pamatojums katrai darbībai', 'Cenu aptauja, piedāvājumi, līgumi vai iepriekšējā gada izstāžu izmaksas katrai plānotajai vai uzsāktajai darbībai.', 'file', true, 40),
  ('liaa_export_plan', 'pasparbaude', 'Pašpārbaudes kalkulatora punktu skaits', 'LIAA pašpārbaudes kalkulatorā iegūtie punkti (vajag vismaz 9).', 'text', true, 45),
  ('liaa_export_plan', 'de_minimis_nr', 'EDS de minimis veidlapas numurs', 'Aizpildiet de minimis veidlapu VID EDS un ierakstiet tās numuru.', 'text', true, 50),
  ('liaa_export_plan', 'pilnvara', 'Pilnvara', 'Vajadzīga tikai tad, ja pieteikumu iesniedz persona bez paraksttiesībām.', 'file', false, 60),
  -- LIAA inovāciju vaučers
  ('liaa_voucher', 'ligums', 'Parakstīts sadarbības līgums', 'Līgums ar Piešķirts, parakstīts ar eParakstu vai ieskenēts.', 'file', true, 10),
  ('liaa_voucher', 'mvk_deklaracija', 'MVK deklarācija', 'Aizpildīta MVK deklarācija (xlsx vai parakstīts edoc).', 'file', true, 20),
  ('liaa_voucher', 'produkta_apraksts', 'Jaunā produkta vai tehnoloģijas apraksts', 'Īss apraksts, pieprasījuma pamatojums un attīstības plāns no izstrādes līdz ieviešanai ražošanā.', 'file', true, 25),
  ('liaa_voucher', 'cenu_piedavajumi', 'Cenu aptauja: vismaz 3 pakalpojuma sniedzēju piedāvājumi', 'Salīdzināmi piedāvājumi no vismaz trim sniedzējiem, saņemti pirms pieteikuma.', 'file', true, 30),
  ('liaa_voucher', 'interesu_konflikts', 'Apliecinājums par interešu konflikta neesību', 'Apliecinājums, ka ar izvēlēto pakalpojuma sniedzēju nav interešu konflikta (LIAA prasība kopš 12.11.2026).', 'file', true, 35),
  ('liaa_voucher', 'gada_parskats', 'Pēdējais gada pārskats', 'Pēdējā noslēgtā gada pārskats.', 'file', false, 40),
  ('liaa_voucher', 'de_minimis_nr', 'EDS de minimis veidlapas numurs', 'Aizpildiet de minimis veidlapu VID EDS un ierakstiet tās numuru.', 'text', true, 50),
  ('liaa_voucher', 'pilnvara', 'Pilnvara', 'Vajadzīga tikai tad, ja pieteikumu iesniedz persona bez paraksttiesībām.', 'file', false, 60),
  -- Vispārīgs grants (ALTUM, CFLA, EK projekti)
  ('grant_generic', 'ligums', 'Parakstīts sadarbības līgums', 'Līgums ar Piešķirts, parakstīts ar eParakstu vai ieskenēts.', 'file', true, 10),
  ('grant_generic', 'mvk_deklaracija', 'MVK deklarācija', 'Aizpildīta MVK deklarācija (xlsx vai parakstīts edoc).', 'file', true, 20),
  ('grant_generic', 'gada_parskats', 'Pēdējais gada pārskats', 'Pēdējā noslēgtā gada pārskats.', 'file', true, 30),
  ('grant_generic', 'de_minimis_nr', 'EDS de minimis veidlapas numurs', 'Aizpildiet de minimis veidlapu VID EDS un ierakstiet tās numuru.', 'text', true, 40),
  ('grant_generic', 'pilnvara', 'Pilnvara', 'Vajadzīga tikai tad, ja pieteikumu iesniedz persona bez paraksttiesībām.', 'file', false, 50)
on conflict (template_code, code) do update set label_lv = excluded.label_lv, help_lv = excluded.help_lv,
  kind = excluded.kind, required = excluded.required, sort = excluded.sort;
