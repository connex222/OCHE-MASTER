# OCHE 3D view (TV only)

The TV can show the board in 3D: real lighting, darts with shadows, a camera that
follows each dart to the board, and slow motion on big moments (bullseye, the
third dart of a 180, a game shot, Shanghai). Phones do not change.

The 3D view only **draws**. The server still decides where every dart lands and
what it scores, exactly as before. If the 3D view is missing, unsupported or too
slow, the TV quietly uses the original 2D view.

## Files

| File | What it is |
|---|---|
| `tools/oche3d/src/oche3d.js` | The 3D view source (edit this) |
| `public/assets/js/oche3d.js` | The built file the TV loads: the source plus three.js in one offline file. **Committed**, so Render needs no build step |

## Rebuild after editing the source

```
cd tools/oche3d
npm install
npm run build
```

Then commit `public/assets/js/oche3d.js` as well as the source.

## On the TV

- **3D view / 2D view** button (bottom of the board area), or press **3** on a keyboard.
- The choice is remembered on that TV.
- If the TV is too slow it first lowers the quality, then switches to 2D and remembers it.
  Press the button to try 3D again.
