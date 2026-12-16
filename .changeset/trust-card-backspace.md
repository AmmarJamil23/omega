---
"@omega/cli": patch
---

Fixed: on the first-launch directory trust card, Backspace and Delete now remove the last character of the message typed there. Before, typed characters were kept for the message box but could not be deleted. Erasing never unlocks Enter or Space and never moves the highlight, so a typed sentence still cannot decide trust.
