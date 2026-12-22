import { parentOrigin } from './iframe'

export function getImageLink(image: string, original: boolean = false, redirect: boolean = false) {
  const tokenized = image.split(':', 2)
  const hasPrefix = tokenized.length === 2 && tokenized[0].toLowerCase() !== 'file'
  let origin = parentOrigin()
  if (hasPrefix) {
    const prefix = tokenized[0].toLowerCase()
    origin = prefix === 'en' ? 'https://minecraft.wiki' : `https://${prefix}.minecraft.wiki`
  }
  const normalized = tokenized[tokenized.length - 1].replace(/^File:/, '').replace(/ /g, '_')
  const capitalized = normalized.charAt(0).toUpperCase() + normalized.slice(1)

  if(redirect) {
    return `${origin}/Special:Redirect/file/${encodeURIComponent(capitalized)}`
  }else{
    const query = original ? '?format=original' : ''
    return `${origin}/images/${encodeURIComponent(capitalized)}${query}`
  }
}
