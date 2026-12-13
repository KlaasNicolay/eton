#!/usr/bin/env python3
"""Maakt de Opdracht 'Eton Gewicht' als plist (nog niet ondertekend).

De Opdracht:
1. vraagt bij installatie om je koppellink uit Eton (importvraag);
2. vraagt Eton of een overdracht nodig is (45 minuten pauze, behalve met invoer "nu");
3. zoekt je wegingen van de laatste 30 dagen in Apple Health, oudste eerst;
4. stuurt ze als regels "datum;waarde" naar je koppellink;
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


def prop(v, name, date_format=None):
    v = dict(v)
    aggs = [{'Type': 'WFPropertyVariableAggrandizement', 'PropertyName': name}]
    if date_format:
        aggs.append({'Type': 'WFDateFormatVariableAggrandizement', 'WFDateFormatStyle': 'Custom', 'WFDateFormat': date_format})
    v['Aggrandizements'] = aggs
    return v


# 0. De koppellink: bij het toevoegen vraagt iOS hierom (importvraag op actie 0).
link_id = uid()
act('is.workflow.actions.gettext', {'UUID': link_id, 'WFTextActionText': ''})
act('is.workflow.actions.setvariable', {'WFVariableName': 'Koppellink', 'WFInput': attach(out(link_id, 'Tekst'))})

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
    'WFInput': {'Type': 'Variable', 'Variable': attach(out(need_id, 'Inhoud van URL'))},
})
act('is.workflow.actions.exit', {})
act('is.workflow.actions.conditional', {'GroupingIdentifier': g1, 'WFControlFlowMode': 2})

# 2. Wegingen van de laatste 30 dagen, oudste eerst.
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
                {'Bounded': True, 'Operator': 1002, 'Property': 'Start Date', 'Removable': True,
                 'Values': {'Number': '30', 'Unit': 16}},
            ],
        },
        'WFSerializationType': 'WFContentPredicateTableTemplate',
    },
    'WFContentItemSortProperty': 'Start Date',
    'WFContentItemSortOrder': 'Oldest First',
})

# 3. Per weging een regel "2026-12-12;82,3".
g2 = uid()
act('is.workflow.actions.repeat.each', {
    'GroupingIdentifier': g2, 'WFControlFlowMode': 0,
    'WFInput': attach(out(find_id, 'Gezondheidsmonsters')),
})
line_id = uid()
item = var('Repeat Item')
act('is.workflow.actions.gettext', {
    'UUID': line_id,
    'WFTextActionText': text(prop(item, 'Start Date', 'yyyy-MM-dd'), ';', prop(item, 'Value')),
})
rep_id = uid()
act('is.workflow.actions.repeat.each', {'GroupingIdentifier': g2, 'WFControlFlowMode': 2, 'UUID': rep_id})
lines_id = uid()
act('is.workflow.actions.text.combine', {
    'UUID': lines_id, 'WFTextSeparator': 'New Lines',
    'text': attach(out(rep_id, 'Herhaalresultaten')),
})

# 4. Versturen.
send_id = uid()
act('is.workflow.actions.downloadurl', {
    'UUID': send_id, 'WFHTTPMethod': 'POST', 'WFHTTPBodyType': 'JSON',
    'WFURL': text(var('Koppellink')),
    'WFJSONValues': {
        'Value': {'WFDictionaryFieldValueItems': [
            {'WFItemType': 0, 'WFKey': text('gewicht'), 'WFValue': text(out(lines_id, 'Gecombineerde tekst'))},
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
    'UUID': msg_id, 'WFDictionaryKey': 'melding',
    'WFInput': attach(out(send_id, 'Inhoud van URL')),
})
act('is.workflow.actions.notification', {
    'WFNotificationActionTitle': 'Eton',
    'WFNotificationActionBody': text(out(msg_id, 'Woordenboekwaarde')),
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
