{
  const manifest = __MANIFEST__
  if (location.protocol === 'https:' || location.protocol === 'http:') {
    const path = new URL(location.href)
    path.hash = path.search = path.username = path.password = ''
    manifest.start_url = manifest.scope = manifest.id = path.href
    const link = document.createElement('link')
    link.rel = 'manifest'
    link.href = URL.createObjectURL(new Blob([JSON.stringify(manifest)], { type: 'application/manifest+json' }))
    document.head.append(link)
  }
}
