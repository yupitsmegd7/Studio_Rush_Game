"""Decode a rendered Studio Rush QR from stdin; compare its URL to argv[1]."""
import ctypes
from ctypes.util import find_library
import pymupdf
import sys

lib = ctypes.CDLL(find_library('zbar') or 'libzbar.so.0')
ptr, uint, integer = ctypes.c_void_p, ctypes.c_uint, ctypes.c_int
def fn(name, restype, *args):
    item = getattr(lib, name)
    item.restype, item.argtypes = restype, args
    return item

new_image = fn('zbar_image_create', ptr)
new_scanner = fn('zbar_image_scanner_create', ptr)
set_format = fn('zbar_image_set_format', None, ptr, ctypes.c_ulong)
set_size = fn('zbar_image_set_size', None, ptr, uint, uint)
set_data = fn('zbar_image_set_data', None, ptr, ptr, ctypes.c_ulong, ptr)
scan = fn('zbar_scan_image', integer, ptr, ptr)
first = fn('zbar_image_first_symbol', ptr, ptr)
symbol_data = fn('zbar_symbol_get_data', ctypes.c_char_p, ptr)
free_scanner = fn('zbar_image_scanner_destroy', None, ptr)
free_image = fn('zbar_image_destroy', None, ptr)

with pymupdf.open(stream=sys.stdin.buffer.read(), filetype='svg') as drawing:
    page = drawing[0]
    raster = page.get_pixmap(matrix=pymupdf.Matrix(9, 9), colorspace=pymupdf.csGRAY, alpha=False)
    width, height, raw = raster.width, raster.height, raster.samples
assert len(raw) == width * height
pixels = ctypes.create_string_buffer(raw)
scanner, image = new_scanner(), new_image()
try:
    set_format(image, int.from_bytes(b'Y800','little'))
    set_size(image, width, height)
    set_data(image, pixels, len(raw), None)
    if scan(scanner, image) != 1:
        raise RuntimeError('Expected one decodable QR')
    actual = symbol_data(first(image)).decode('utf-8')
    if actual != sys.argv[1]:
        raise RuntimeError('Decoded QR destination differs from the room join URL')
finally:
    free_image(image)
    free_scanner(scanner)
