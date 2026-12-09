// Tile-grid geometry for the kiosk wall. The wall runs fullscreen with the
// toolbar collapsed (?kiosk forces toolbarCollapsed), so the grid is a uniform
// columns x rows matrix over the window area. Verified empirically against
// native 3840x2160 captures (window height occasionally 2159 — crops are
// clamped by the capture helper).
export function tileRects(windowWidth, windowHeight, columns, rows) {
  const tw = windowWidth / columns;
  const th = windowHeight / rows;
  const rects = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < columns; c++) {
      rects.push({
        index: r * columns + c,
        col: c, row: r,
        x: Math.round(c * tw),
        y: Math.round(r * th),
        w: Math.round((c + 1) * tw) - Math.round(c * tw),
        h: Math.round((r + 1) * th) - Math.round(r * th),
      });
    }
  }
  return rects;
}

// Banner crop: bottom fraction of the tile, inset slightly to avoid tile-edge
// borders. Headlines/lower-thirds live here for most news channels.
export function bannerCrop(tile, fraction) {
  const bh = Math.round(tile.h * fraction);
  return {
    x: tile.x + 2,
    y: tile.y + tile.h - bh,
    w: tile.w - 4,
    h: bh - 2,
  };
}
