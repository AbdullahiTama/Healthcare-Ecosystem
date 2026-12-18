// The address of a seller's store on CareFind (StorePage). Its own module so the pages that link to a store (the
// product page, the business profile) do not load the store page. CareHub's Storefront section builds the same address
// (CAREFIND_ORIGIN + /store/<business id>).
export const storePath = (businessId) => `/store/${encodeURIComponent(businessId)}`
