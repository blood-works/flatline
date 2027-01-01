"""Derive the roadmap summary from the existing plan and check its decision history."""
import argparse
from datetime import date
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parent
ISSUE = r'https://github\.com/[^/\s)]+/[^/\s)]+/(?:issues|pull)/\d+'


def require(ok, message):
    if not ok:
        raise SystemExit(message)


def summary(record, root=ROOT):
    roadmap = (root.parent / 'core-reliability.md').read_text()
    plan = roadmap.split('## Execution checklist\n', 1)[1].split('\n## ', 1)[0]
    matrix = roadmap.split('## Regression cases from other workflow engines\n', 1)[1].split('\n## ', 1)[0]
    register = (root.parent / 'workflow-engine-issues.md').read_text()
    coverage = (root.parent / 'p0-coverage.md').read_text()
    index = (root / 'README.md').read_text()
    entries = re.findall(r'^\| \[(FL-\d+)\]\((\w+).md#fl-\d+\) \| ([^|]+?) \| ([^|]+?) \| [^|]+ \| (\d+|—) \|', index, re.M)
    decisions = {}
    for row in re.findall(r'^\| [^|\n]* \| FL-\d+ \|.*$', record, re.M):
        fields = [part.strip() for part in row.split('|', 4)]
        require(len(fields) == 5 and row.endswith('|'), f'Malformed sign-off row {row}')
        _, stamp, ticket, action, evidence = fields
        try:
            day = date.fromisoformat(stamp)
        except ValueError:
            raise SystemExit(f'Invalid date for {ticket}') from None
        require(day.isoformat() == stamp, f'Invalid date for {ticket}')
        require(evidence[:-1].strip(), f'Missing evidence for {ticket}')
        require(action in ('Closed locally', 'Reopened'), f'Unknown decision for {ticket}')
        require(ticket in decisions or action == 'Closed locally', f'Reopening {ticket} before closure')
        require(decisions.get(ticket) != (action == 'Closed locally'), f'Repeated decision for {ticket}')
        decisions[ticket] = action == 'Closed locally'
    cases, seen, links, owners = [], [], {}, {}
    lines = ['| Stage | Signed off | Remaining tickets | Register cases |',
             '| --- | ---: | --- | ---: |']
    sections = re.split(r'^### ', plan, flags=re.M)[1:]
    stages = ['p0', 'p1', 'p2', 'p3', 'release']
    require(len(sections) == len(stages), 'Check roadmap stage headings')
    for stage, section in zip(stages, sections):
        checks = re.findall(r'^- \[([ x])\] (.+)$', section, re.M)
        tickets = [row for row in entries if row[1] == stage]
        source = (root / (stage + '.md')).read_text()
        bodies = dict(re.findall(r'^## (FL-\d+)\n(.*?)(?=^## |\Z)', source, re.M | re.S))
        require(len(checks) == len(tickets) == len(bodies), f'Count differs in {stage}')
        remaining = []
        count = 0
        for (mark, label), (ticket, _, group, title, number) in zip(checks, tickets):
            seen.append(ticket)
            body = bodies[ticket]
            require(f'**{title}**' in body, f'Title mismatch for {ticket}')
            line = re.sub(r'^P0\.\d · ', '', label).replace('](#', '](../core-reliability.md#')
            require(line in body, f'Plan and ticket wording differ for {ticket}')
            if group.startswith('P0.'):
                require(label.startswith(group + ' · '), f'Workstream mismatch for {ticket}')
            require((mark == 'x') == decisions.get(ticket, False), f'Check sign-off history for {ticket}')
            ids = re.findall(r'^\| (C\d{3}) \|', body, re.M)
            linked = re.findall(r'^\| (C\d{3}) \| [^|\n]*?(' + ISSUE + r')', body, re.M)
            require([case for case, _ in linked] == ids, f'Missing issue URL for {ticket}')
            links.update(linked)
            owners.update((case, ticket) for case in ids)
            require(len(ids) == int(number.replace('—', '0')), f'Case count differs for {ticket}')
            count += len(ids)
            cases.extend(ids)
            if mark != 'x':
                remaining.append(f'[{ticket[3:]}]({stage}.md#{ticket.lower()})')
        if stage == 'p0':
            indexed = re.findall(r'^(?:\| |- \*\*)(C\d{3})\b', coverage, re.M)
            require(sorted(indexed) == sorted(cases), 'Check the 74 P0 coverage entries')
            for case, assigned in re.findall(r'^\| (C\d{3}) \| (FL-\d+) \|', coverage, re.M):
                require(assigned == owners[case], f'{case} belongs to {owners[case]} in P0 coverage')
        if stage == 'p1':
            report = (root.parent / 'p1-coverage.md').read_text()
            reported = re.findall(r'\bC\d{3}\b', report)
            expected = [case for case, owner in owners.items() if owner in bodies]
            require(sorted(reported) == sorted(expected), 'Check the 23 P1 coverage entries')
        for prefix, size in [('U', 12), ('R', 7)]:
            expected = size if stage == {'U': 'p0', 'R': 'p3'}[prefix] else 0
            ids = re.findall(r'^\| (' + prefix + r'\d+) \|', source, re.M)
            require(sorted(ids) == [f'{prefix}{n:02d}' for n in range(1, expected+1)], f'{prefix} fixtures differ')
            if stage == 'p0' and prefix == 'U':
                reported = re.findall(r'^\| (U\d+) \|', coverage, re.M)
                require(sorted(ids) == sorted(reported), 'Check upgrade coverage against P0 fixtures')
        name = 'Release' if stage == 'release' else stage.upper()
        lines.append(f'| [{name}]({stage}.md) | {len(checks)-len(remaining)}/{len(checks)} | {", ".join(remaining) or "—"} | {count} |')
    require(seen == [f'FL-{i:02d}' for i in range(1, 44)] and decisions.keys() <= set(seen), 'Ticket IDs differ')
    require(sorted(cases) == [f'C{i:03d}' for i in range(1, 101)], 'Missing or repeated register case')
    require(sorted(links.values()) == sorted(re.findall(ISSUE, register)) and len(set(links.values())) == 100,
            'Issue register differs from ticket assignments')
    # Compare identities as well as totals. A swap between two ticket links
    # otherwise leaves the complete set of 100 upstream URLs unchanged.
    historical = register.split('## Closed reports and published contracts\n', 1)[1].split('\n## ', 1)[0]
    current, earlier = re.findall(ISSUE, matrix), re.findall(ISSUE, historical)
    require(len(current) == 95 and len(earlier) == 5, 'Review matrix and historical assignments')
    for index, issue in enumerate(current + earlier, 1):
        case = f'C{index:03d}'
        require(links[case] == issue, f'Check stable case {case} against {issue} before reordering')
    return '\n'.join(lines)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--write', action='store_true')
    args = parser.parse_args()
    path = ROOT / 'progress.md'
    original = path.read_text()
    before, rest = original.split('<!-- summary -->\n')
    _, after = rest.split('<!-- end summary -->')
    updated = before + '<!-- summary -->\n' + summary(original) + '\n<!-- end summary -->' + after
    if args.write and updated != original:
        path.write_text(updated)
    else:
        require(updated == original, 'Stale summary. Review decisions and run with --write.')
    print('Checked 43 tickets, 100 register cases, 12 upgrade fixtures and 7 cluster exercises.')
