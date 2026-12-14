import { describe, expect, test } from 'bun:test'

import { imageValue, parseImageDataUrl } from '../image'

const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII='
const JPEG = '/9j/4AAQSkZJRg=='
const WEBP = 'UklGRhIAAABXRUJQVlA4TAYAAAAvAAAAAAfQ//73v/+BiOh/AAA='
const GIF = 'R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw=='

describe('parseImageDataUrl', () => {
  test('reads each accepted type', () => {
    expect(parseImageDataUrl(`data:image/png;base64,${PNG}`)).toEqual({ mimeType: 'image/png', base64: PNG })
    expect(parseImageDataUrl(`data:image/jpeg;base64,${JPEG}`)).toEqual({ mimeType: 'image/jpeg', base64: JPEG })
    expect(parseImageDataUrl(`data:image/webp;base64,${WEBP}`)).toEqual({ mimeType: 'image/webp', base64: WEBP })
    expect(parseImageDataUrl(`data:image/gif;base64,${GIF}`)).toEqual({ mimeType: 'image/gif', base64: GIF })
  })

  test('reads an upper-case type, image/jpg and parameters before base64', () => {
    expect(parseImageDataUrl(`data:image/PNG;base64,${PNG}`)).toEqual({ mimeType: 'image/png', base64: PNG })
    expect(parseImageDataUrl(`data:image/jpg;base64,${JPEG}`)).toEqual({ mimeType: 'image/jpeg', base64: JPEG })
    expect(parseImageDataUrl(`data:image/png;charset=utf-8;base64,${PNG}`)).toEqual({ mimeType: 'image/png', base64: PNG })
  })

  test('rejects anything that is not an accepted, matching data URL', () => {
    expect(parseImageDataUrl('data:image/png;base64,')).toBeNull()
    expect(parseImageDataUrl('data:image/png;base64,aGVsbG8=')).toBeNull()
    expect(parseImageDataUrl(`data:image/svg+xml;base64,${PNG}`)).toBeNull()
    expect(parseImageDataUrl(`data:text/plain;base64,${PNG}`)).toBeNull()
    expect(parseImageDataUrl(`data:image/png,${PNG}`)).toBeNull()
    expect(parseImageDataUrl(PNG)).toBeNull()
    expect(parseImageDataUrl(undefined)).toBeNull()
    expect(parseImageDataUrl(7)).toBeNull()
    expect(parseImageDataUrl(`data:image/png;base64,${JPEG}`)).toBeNull()
  })
})

describe('imageValue', () => {
  test('splits the image from the rest of the object', () => {
    expect(imageValue({ image: `data:image/png;base64,${PNG}`, name: 'shot', n: 1 })).toEqual({
      image: { mimeType: 'image/png', base64: PNG },
      rest: { name: 'shot', n: 1 },
    })
    expect(imageValue({ image: `data:image/png;base64,${PNG}` })).toEqual({
      image: { mimeType: 'image/png', base64: PNG },
      rest: {},
    })
  })

  test('null when there is no acceptable image', () => {
    expect(imageValue(null)).toBeNull()
    expect(imageValue('image')).toBeNull()
    expect(imageValue([{ image: `data:image/png;base64,${PNG}` }])).toBeNull()
    expect(imageValue({})).toBeNull()
    expect(imageValue({ image: 'data:image/png;base64,aGVsbG8=' })).toBeNull()
    expect(imageValue({ image: 5 })).toBeNull()
  })
})
