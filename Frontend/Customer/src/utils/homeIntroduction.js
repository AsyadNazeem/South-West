export const homeTitle = 'South West online electronics store'
export const homeDescription = 'Browse computers, components and accessories. Explore the catalogue by category or brand, or see current Special Offers.'
export const homeLinks = [
  ['/shop', 'Shop all products'], ['/offers', 'Special Offers'],
  ['/categories', 'Browse categories'], ['/brands', 'Browse brands'],
  ['/shipping', 'Shipping information'], ['/returns', 'Returns policy'],
]

export let homeCatalogueLinks = []

export function captureHomeCatalogueLinks() {
  homeCatalogueLinks = [...document.querySelectorAll('#app [data-home-catalogue] a')].map(link =>
    [link.getAttribute('href'), link.textContent])
}
