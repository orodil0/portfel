/** Czas lokalny Warszawy → ISO UTC (z uwzględnieniem czasu letniego). */
export function warsawIso(date: string, time = '12:00:00'): string {
  const guess = Date.parse(`${date}T${time}Z`)
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Warsaw', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(guess))
  const g = (t: string) => parts.find(p => p.type === t)!.value
  const local = Date.parse(`${g('year')}-${g('month')}-${g('day')}T${g('hour') === '24' ? '00' : g('hour')}:${g('minute')}:${g('second')}Z`)
  return new Date(guess - (local - guess)).toISOString()
}
