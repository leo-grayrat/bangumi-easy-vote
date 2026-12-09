// Original geometric trend arrows; no pixels are copied from reference artwork.
const shapes = {
  up: [54, 59, '27,3 51,28 37,28 37,55 17,55 17,28 3,28', '#36c120'],
  down: [54, 59, '17,4 37,4 37,31 51,31 27,56 3,31 17,31', '#dd0000'],
  flat: [66, 49, '3,16 42,16 42,4 63,24 42,45 42,33 3,33', '#ffb018'],
};

export const TREND_ICON_DATA_URLS = Object.fromEntries(
  Object.entries(shapes).map(([state, [width, height, points, fill]]) => [
    state,
    'data:image/svg+xml,' + encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><polygon points="${points}" fill="${fill}"/></svg>`
    ),
  ])
);

export async function loadTrendIcons() {
  const entries = await Promise.all(Object.entries(TREND_ICON_DATA_URLS).map(async ([state, src]) => {
    const image = new Image();
    image.src = src;
    if (image.decode) await image.decode();
    else await new Promise((resolve, reject) => { image.onload = resolve; image.onerror = reject; });
    return [state, image];
  }));
  return Object.fromEntries(entries);
}
