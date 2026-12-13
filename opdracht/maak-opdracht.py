#!/usr/bin/env python3
"""Maakt de Opdracht 'Eton Gewicht' als plist (nog niet ondertekend).

De Opdracht:
1. vraagt bij installatie om je koppellink uit Eton (importvraag);
2. vraagt Eton of een overdracht nodig is (45 minuten pauze, behalve met invoer "nu");
3. zoekt je wegingen van de laatste 30 dagen in Apple Health, oudste eerst;
4. stuurt de datums en de waarden als twee lijsten naar je koppellink;
5. toont het antwoord van Eton als je hem met de knop in Eton startte.

Ondertekenen kan alleen op een Mac:
  python3 opdracht/maak-opdracht.py opdracht/eton-gewicht.plist
  plutil -convert binary1 -o /tmp/in.shortcut opdracht/eton-gewicht.plist
  shortcuts sign --mode anyone --input /tmp/in.shortcut --output "public/Eton Gewicht.shortcut"
"""
import plistlib
import sys
import uuid

OBJ = '￼'                       # plek van een variabele in een tekst
actions = []


def uid():
    return str(uuid.uuid4()).upper()


def act(ident, params):
    actions.append({'WFWorkflowActionIdentifier': ident, 'WFWorkflowActionParameters': params})
    return params


def out(action_uuid, name):
    return {'Type': 'ActionOutput', 'OutputUUID': action_uuid, 'OutputName': name}


def var(name):
    return {'Type': 'Variable', 'VariableName': name}


INPUT = {'Type': 'ExtensionInput'}


def text(*parts):
    """Tekst met variabelen: strings en dicts (variabelen) door elkaar."""
    string, attachments = '', {}
    for p in parts:
        if isinstance(p, str):
            string += p
        else:
            pos = len(string.encode('utf-16-le')) // 2
            attachments['{%d, 1}' % pos] = p
            string += OBJ
    return {'Value': {'string': string, 'attachmentsByRange': attachments}, 'WFSerializationType': 'WFTextTokenString'}


def attach(v):
    return {'Value': v, 'WFSerializationType': 'WFTextTokenAttachment'}


def prop(v, name, iso=False):
    v = dict(v)
    aggs = [{'Type': 'WFPropertyVariableAggrandizement', 'PropertyName': name}]
    if iso:
        aggs.append({'Type': 'WFDateFormatVariableAggrandizement', 'WFDateFormatStyle': 'ISO 8601', 'WFISO8601IncludeTime': True})
    v['Aggrandizements'] = aggs
    return v


# 0. De koppellink: bij het toevoegen vraagt iOS hierom (importvraag op actie 0).
link_id = uid()
act('is.workflow.actions.gettext', {'UUID': link_id, 'WFTextActionText': ''})
act('is.workflow.actions.setvariable', {'WFVariableName': 'Koppellink', 'WFInput': attach(out(link_id, 'Text'))})

# 1. Is een overdracht nodig?
need_id = uid()
act('is.workflow.actions.downloadurl', {
    'UUID': need_id, 'WFHTTPMethod': 'GET',
    'WFURL': text(var('Koppellink'), '/nodig?invoer=', INPUT),
})
g1 = uid()
act('is.workflow.actions.conditional', {
    'GroupingIdentifier': g1, 'WFControlFlowMode': 0,
    'WFCondition': 99, 'WFConditionalActionString': 'nee',          # 99 = bevat
    'WFInput': {'Type': 'Variable', 'Variable': attach(out(need_id, 'Contents of URL'))},
})
act('is.workflow.actions.exit', {})
act('is.workflow.actions.conditional', {'GroupingIdentifier': g1, 'WFControlFlowMode': 2})

# 2. Wegingen van de laatste 30 dagen, oudste eerst.
#    Operator 4 = "is", 1001 = "is in de laatste" (1002 zou "is vandaag" zijn); Unit 16 = dagen.
find_id = uid()
act('is.workflow.actions.filter.health.quantity', {
    'UUID': find_id,
    'WFContentItemFilter': {
        'Value': {
            'WFActionParameterFilterPrefix': 1,
            'WFContentPredicateBoundedDate': False,
            'WFActionParameterFilterTemplates': [
                {'Bounded': True, 'Operator': 4, 'Property': 'Type', 'Removable': False,
                 'Values': {'Enumeration': {'Value': 'Weight', 'WFSerializationType': 'WFStringSubstitutableState'}}},
                {'Bounded': True, 'Operator': 1001, 'Property': 'Start Date', 'Removable': True,
                 'Values': {'Number': 30, 'Unit': 16}},
            ],
        },
        'WFSerializationType': 'WFContentPredicateTableTemplate',
    },
    'WFContentItemSortProperty': 'Start Date',
    'WFContentItemSortOrder': 'Oldest First',
})
samples = out(find_id, 'Health Samples')

# 3. Geen wegingen gevonden: stoppen.
g2 = uid()
act('is.workflow.actions.conditional', {
    'GroupingIdentifier': g2, 'WFControlFlowMode': 0, 'WFCondition': 101,      # 101 = heeft geen waarde
    'WFInput': {'Type': 'Variable', 'Variable': attach(samples)},
})
act('is.workflow.actions.exit', {})
act('is.workflow.actions.conditional', {'GroupingIdentifier': g2, 'WFControlFlowMode': 2})

# 4. Versturen: twee lijsten met op elke regel een datum of een waarde, in dezelfde volgorde.
send_id = uid()
act('is.workflow.actions.downloadurl', {
    'UUID': send_id, 'WFHTTPMethod': 'POST', 'WFHTTPBodyType': 'JSON',
    'WFURL': text(var('Koppellink')),
    'WFJSONValues': {
        'Value': {'WFDictionaryFieldValueItems': [
            {'WFItemType': 0, 'WFKey': text('datums'), 'WFValue': text(prop(samples, 'Start Date', iso=True))},
            {'WFItemType': 0, 'WFKey': text('waarden'), 'WFValue': text(prop(samples, 'Value'))},
        ]},
        'WFSerializationType': 'WFDictionaryFieldValue',
    },
})

# 5. Alleen bij de knop in Eton (invoer "nu") een seintje met het antwoord.
g3 = uid()
act('is.workflow.actions.conditional', {
    'GroupingIdentifier': g3, 'WFControlFlowMode': 0,
    'WFCondition': 99, 'WFConditionalActionString': 'nu',
    'WFInput': {'Type': 'Variable', 'Variable': attach(INPUT)},
})
msg_id = uid()
act('is.workflow.actions.getvalueforkey', {
    'UUID': msg_id, 'WFGetDictionaryValueType': 'Value', 'WFDictionaryKey': 'melding',
    'WFInput': attach(out(send_id, 'Contents of URL')),
})
act('is.workflow.actions.notification', {
    'WFNotificationActionTitle': 'Eton',
    'WFNotificationActionBody': text(out(msg_id, 'Dictionary Value')),
})
act('is.workflow.actions.conditional', {'GroupingIdentifier': g3, 'WFControlFlowMode': 2})

shortcut = {
    'WFWorkflowMinimumClientVersion': 900,
    'WFWorkflowMinimumClientVersionString': '900',
    'WFWorkflowClientVersion': '2607.0.2',
    'WFWorkflowIcon': {'WFWorkflowIconStartColor': 4282601983, 'WFWorkflowIconGlyphNumber': 59511},
    'WFWorkflowTypes': [],
    'WFWorkflowInputContentItemClasses': ['WFStringContentItem'],
    'WFWorkflowHasShortcutInputVariables': True,
    'WFWorkflowOutputContentItemClasses': [],
    'WFWorkflowHasOutputFallback': False,
    'WFWorkflowImportQuestions': [{
        'ActionIndex': 0, 'Category': 'Parameter', 'ParameterKey': 'WFTextActionText',
        'Text': 'Plak je koppellink uit Eton (Eton heeft hem al voor je gekopieerd).',
        'DefaultValue': '',
    }],
    'WFQuickActionSurfaces': [],
    'WFWorkflowActions': actions,
}

with open(sys.argv[1] if len(sys.argv) > 1 else 'eton-gewicht.plist', 'wb') as f:
    plistlib.dump(shortcut, f, fmt=plistlib.FMT_XML)
