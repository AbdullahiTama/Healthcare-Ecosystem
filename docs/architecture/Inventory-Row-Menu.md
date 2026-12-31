# Inventory row menu

Each product row, and each card on a phone, ends in one three-dot button: Edit product, Add stock, View stock history, Delete product.
Entries follow the permissions the old buttons had, and the database checks each again. Services have no stock entries. Delete still
asks first; the wording now says the product can be brought back from Recently deleted, which was already true.

The menu is the design system's `ActionMenu` with `floating`: the list is drawn on the page, so a scrolling table cannot cut it off.
It opens upwards near the bottom of the screen, stays inside the sides and follows its button while the page scrolls. Escape, Tab, a
click outside or opening another row's menu closes it. Arrow keys, Home and End move through it, and focus returns to the button.

Tests: `Inventory.rowMenu.test.jsx` and the existing Inventory tests.
