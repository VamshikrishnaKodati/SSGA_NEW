export function reportTotals(rows) {
  return Object.fromEntries(['employeeCount', 'gross', 'deductions', 'net'].map(key => [key,
    rows.every(row => row[key] != null && row[key] !== '' && Number.isFinite(Number(row[key])))
      ? rows.reduce((sum, row) => sum + Math.round(Number(row[key]) * 100), 0) / 100 : null,
  ]))
}

export function wingSummary(rows) {
  const groups = new Map()
  for (const row of rows) {
    const key = row.wingId ?? row.wingName ?? 'Unassigned'
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(row)
  }
  return [...groups.entries()].map(([id, group]) => ({
    id, wing: group[0].wingName || 'Unassigned', divisionCount: group.length, ...reportTotals(group),
  })).sort((a, b) => a.wing.localeCompare(b.wing))
}
