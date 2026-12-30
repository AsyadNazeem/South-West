export function getColorHex(name, suppliedHex = '') {
  if (suppliedHex) {
    const hex = String(suppliedHex).startsWith('#')
      ? String(suppliedHex)
      : `#${suppliedHex}`

    if (/^#[0-9a-f]{3,8}$/i.test(hex)) return hex
  }

  const colors = {
    black: '#171717',
    white: '#ffffff',
    red: '#e53935',
    blue: '#2563eb',
    green: '#16a34a',
    yellow: '#facc15',
    orange: '#f97316',
    purple: '#9333ea',
    pink: '#ec4899',
    grey: '#9ca3af',
    gray: '#9ca3af',
    silver: '#c0c0c0',
    gold: '#d4af37',
    brown: '#854d0e'
  }

  return colors[String(name || '').trim().toLowerCase()] || '#e5e7eb'
}

export function getColorSwatchStyle(color) {
  const parts = Array.isArray(color.parts) && color.parts.length
    ? color.parts
    : String(color.name || '')
        .split(/\s*[+,/]\s*/)
        .filter(Boolean)
        .map(name => ({ name, hex: '' }))

  if (parts.length > 1) {
    const stops = parts.map((part, index) => {
      const hex = getColorHex(part.name, part.hex)
      const start = index * 100 / parts.length
      const end = (index + 1) * 100 / parts.length

      return `${hex} ${start}% ${end}%`
    })

    return {
      background: `linear-gradient(90deg, ${stops.join(', ')})`
    }
  }

  return {
    backgroundColor: getColorHex(color.name, color.hex)
  }
}
