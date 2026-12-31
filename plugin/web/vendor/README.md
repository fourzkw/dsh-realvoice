# React browser files

The local Web workbench uses the production UMD files from the npm packages `react@18.3.1` and `react-dom@18.3.1`. Copy `umd/react.production.min.js` to `react.js` and `umd/react-dom.production.min.js` to `react-dom.js`. The corresponding package licenses are [react.LICENSE](./react.LICENSE) and [react-dom.LICENSE](./react-dom.LICENSE).

Keep both versions in sync. DSH uses the React instance provided by its host. The standalone page loads these files from the local service and does not contact a CDN.
