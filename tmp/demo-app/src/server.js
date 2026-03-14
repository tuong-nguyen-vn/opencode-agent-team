const express = require("express");
const path = require("path");

const app = express();
const PORT = 3456;

app.use(express.json());
app.use(express.static(path.join(__dirname, "..", "public")));

// TODO routes will be added by backend worker
// This is the base server setup

module.exports = app;

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`TODO App running at http://localhost:${PORT}`);
  });
}
