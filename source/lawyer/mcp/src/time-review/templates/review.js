// The time review page's script (build plan slices 7 to 9). It steps through the blocks of the
// page's index, asks the listener for a day's cards the first time it shows that day, filters them,
// swaps screenshots (asking for each file only when its slide shows), and posts the Approve, Correct,
// Write off, Split, Merge and Undo clicks to the page's own listener, which saves them to the blocks.
// It draws nothing from a model. nextId is pure, so a test can load this file and call it.

/** The id of the item the step reaches from `currentId`, or null. `items` is in time order, each
 * { id, date, matter, flagged }. Only items that pass the filter count: a matter ("" is all) and,
 * when `flaggedOnly`, the flagged ones. `currentId` need not pass the filter. `step` is 1 or -1. */
function nextId(items, currentId, matter, flaggedOnly, step) {
  var at = -1;
  for (var i = 0; i < items.length; i += 1) {
    if (items[i].id === currentId) at = i;
  }
  var pass = function (item) {
    return (matter === "" || item.matter === matter) && (!flaggedOnly || item.flagged);
  };
  if (step > 0) {
    for (var j = at + 1; j < items.length; j += 1) if (pass(items[j])) return items[j].id;
  } else {
    for (var k = (at < 0 ? items.length : at) - 1; k >= 0; k -= 1) if (pass(items[k])) return items[k].id;
  }
  return null;
}

/** The id of the next item after `currentId` on the same day that is still live (not kept behind a
 * split or merge), or null. The server checks the two are next to each other and of one matter. */
function nextLive(items, currentId) {
  var at = -1;
  for (var i = 0; i < items.length; i += 1) if (items[i].id === currentId) at = i;
  if (at < 0) return null;
  for (var j = at + 1; j < items.length; j += 1) {
    if (items[j].date !== items[at].date) return null;
    if (items[j].live) return items[j].id;
  }
  return null;
}

/** The first item on `date` that passes the matter filter, or null. */
function firstOnDate(items, date, matter) {
  for (var i = 0; i < items.length; i += 1) {
    if (items[i].date === date && (matter === "" || items[i].matter === matter)) return items[i].id;
  }
  return null;
}

if (typeof document !== "undefined") {
  (function () {
    var items = JSON.parse(document.getElementById("review-index").textContent);
    var byId = {};
    items.forEach(function (item) {
      byId[item.id] = item;
    });
    var cards = {};
    var days = {};
    var main = document.getElementById("cards");
    var picker = document.getElementById("date-picker");
    var filter = document.getElementById("matter-filter");
    var note = document.getElementById("nav-note");
    var clearBadge = document.getElementById("day-clear");
    var clear = JSON.parse(document.getElementById("review-clear").textContent);
    var base = location.pathname.replace(/\/?$/, "/");
    var current = null;
    var asked = 0;

    function find(card, cls) {
      return card.querySelector("." + cls);
    }

    function showClear() {
      var date = current === null ? picker.value : byId[current].date;
      var isClear = clear[date] === true;
      clearBadge.textContent = isClear ? "This day is clear" : "This day is not clear";
      clearBadge.className = isClear ? "day-clear is-clear" : "day-clear";
    }

    /** Resolves once the cards of `date` are on the page, asking the listener the first time only. */
    function loadDay(date) {
      if (!days[date]) {
        days[date] = fetch(base + "day/" + encodeURIComponent(date))
          .then(function (res) {
            if (!res.ok) throw new Error("day " + res.status);
            return res.json();
          })
          .then(function (day) {
            day.cards.forEach(function (c) {
              var holder = document.createElement("template");
              holder.innerHTML = c.html;
              var card = holder.content.firstElementChild;
              main.appendChild(card);
              cards[c.id] = card;
              wire(card, c.id);
            });
          })
          .catch(function (err) {
            delete days[date];
            throw err;
          });
      }
      return days[date];
    }

    function show(id) {
      if (id === null) {
        note.textContent = "No further block matches.";
        return;
      }
      asked += 1;
      var mine = asked;
      var date = byId[id].date;
      if (picker.value !== date) picker.value = date;
      note.textContent = cards[id] ? "" : "Loading the day…";
      return loadDay(date).then(
        function () {
          // A later step wins: a slow day does not jump the page back.
          if (mine !== asked) return;
          if (!cards[id]) {
            note.textContent = "This block is no longer on the page. Reload the page.";
            return;
          }
          note.textContent = "";
          if (current !== null && cards[current]) cards[current].hidden = true;
          current = id;
          cards[id].hidden = false;
          slide(cards[id], 0);
          showClear();
          window.scrollTo(0, 0);
        },
        function () {
          if (mine === asked) note.textContent = "The day could not be loaded. Is the session still open?";
        }
      );
    }

    /** Posts one click. On success the page is reloaded at the same block, so it shows what was saved. */
    function post(card, body, then) {
      var message = find(card, "act-note");
      message.textContent = "";
      fetch(base + "click", { method: "POST", body: JSON.stringify(body) })
        .then(function (res) {
          return res.json().then(function (json) {
            return { ok: res.ok, json: json };
          });
        })
        .then(function (result) {
          if (!result.ok) {
            message.textContent = result.json.error || "The click was not saved.";
            return;
          }
          then(result.json);
        })
        .catch(function () {
          message.textContent = "The click could not be sent. Is the session still open?";
        });
    }

    /** Reloads the page at block `id` with the matter filter kept. With `advance`, the reloaded page
     * goes on to the next flagged block, worked out from the index as it stands after the click. */
    function reloadAt(id, advance) {
      location.hash = id + "?m=" + encodeURIComponent(matter()) + (advance ? "&next" : "");
      location.reload();
    }

    /** Refreshes what the session writes after a click (the TimeCamp line) and each day's clear mark. */
    function refresh() {
      if (document.hidden) return;
      fetch(base + "state")
        .then(function (res) {
          return res.ok ? res.json() : null;
        })
        .then(function (state) {
          if (!state) return;
          Object.keys(state.blocks).forEach(function (id) {
            var card = cards[id];
            if (!card) return;
            var line = find(card, "tc-text");
            line.textContent = state.blocks[id].timecamp_text;
            line.className = "tc-text " + state.blocks[id].timecamp_class;
          });
          clear = state.clear;
          showClear();
        })
        .catch(function () {});
    }

    /** Shows the slide `delta` from the one shown, and only then asks for its screenshot. */
    function slide(card, delta) {
      var shots = card.querySelectorAll(".shot");
      if (shots.length === 0) return;
      var at = 0;
      for (var i = 0; i < shots.length; i += 1) if (!shots[i].hidden) at = i;
      var to = Math.max(0, Math.min(shots.length - 1, at + delta));
      for (var j = 0; j < shots.length; j += 1) shots[j].hidden = j !== to;
      var img = shots[to].querySelector("img[data-src]");
      if (img && !img.getAttribute("src")) {
        img.addEventListener("error", function () {
          missing(img);
        });
        img.src = img.getAttribute("data-src");
      }
      var counter = card.querySelector(".shot-count");
      if (counter) counter.textContent = to + 1 + " of " + shots.length;
    }

    /** A screenshot that did not load: asks the listener again to learn why, hides the image and says
     * so in plain words, with Try again. The saved reading under it stays. */
    function missing(img) {
      var box = img.parentNode;
      var line = box.querySelector(".shot-missing");
      if (!line) {
        line = document.createElement("p");
        line.className = "shot-missing none";
        var retry = document.createElement("button");
        retry.type = "button";
        retry.className = "shot-retry";
        retry.textContent = "Try again";
        retry.addEventListener("click", function () {
          line.hidden = true;
          retry.hidden = true;
          img.hidden = false;
          img.src = img.getAttribute("data-src");
        });
        box.appendChild(line);
        box.appendChild(retry);
      }
      img.hidden = true;
      var say = function (text) {
        line.textContent = text;
        line.hidden = false;
        box.querySelector(".shot-retry").hidden = false;
      };
      fetch(img.getAttribute("data-src"))
        .then(function (res) {
          if (res.status === 404) say("This screenshot has not been unlocked on this computer. Ask Claude to unlock this day's screenshots, then click Try again.");
          else if (res.status === 410) say("This page is out of date. Ask Claude for the page again.");
          else say("The screenshot could not be loaded (status " + res.status + ").");
        })
        .catch(function () {
          say("The page's server is not answering. Ask Claude for the page again.");
        });
    }

    function matter() {
      return filter.value;
    }

    document.getElementById("prev").addEventListener("click", function () {
      show(nextId(items, current, matter(), false, -1));
    });
    document.getElementById("next").addEventListener("click", function () {
      show(nextId(items, current, matter(), false, 1));
    });
    document.getElementById("next-flagged").addEventListener("click", function () {
      show(nextId(items, current, matter(), true, 1));
    });
    picker.addEventListener("change", function () {
      show(firstOnDate(items, picker.value, matter()));
    });
    filter.addEventListener("change", function () {
      var onFilter = current !== null && (matter() === "" || byId[current].matter === matter());
      if (!onFilter) show(firstOnDate(items, picker.value, matter()) || nextId(items, null, matter(), false, 1));
    });
    document.addEventListener("keydown", function (event) {
      var tag = event.target.tagName;
      if (current === null || tag === "SELECT" || tag === "INPUT" || tag === "TEXTAREA") return;
      if (event.key === "ArrowLeft") slide(cards[current], -1);
      if (event.key === "ArrowRight") slide(cards[current], 1);
    });

    /** The click's body, with `remember: true` added when the card's Remember box is ticked. */
    function withRemember(card, body) {
      var box = find(card, "f-remember");
      if (box && box.checked) body.remember = true;
      return body;
    }

    /** Connects one card's buttons, when its day arrives. */
    function wire(card, id) {
      var correct = find(card, "edit-correct");
      var writeoff = find(card, "edit-writeoff");
      var prevShot = find(card, "shot-prev");
      var nextShot = find(card, "shot-next");
      if (prevShot) {
        prevShot.addEventListener("click", function () {
          slide(card, -1);
        });
      }
      if (nextShot) {
        nextShot.addEventListener("click", function () {
          slide(card, 1);
        });
      }
      find(card, "act-approve").addEventListener("click", function () {
        post(card, withRemember(card, { act: "approve", block: id }), function () {
          reloadAt(id, true);
        });
      });
      find(card, "act-correct-open").addEventListener("click", function () {
        writeoff.hidden = true;
        correct.hidden = !correct.hidden;
      });
      find(card, "act-writeoff-open").addEventListener("click", function () {
        correct.hidden = true;
        writeoff.hidden = !writeoff.hidden;
      });
      find(card, "correct-cancel").addEventListener("click", function () {
        correct.hidden = true;
      });
      find(card, "writeoff-cancel").addEventListener("click", function () {
        writeoff.hidden = true;
      });
      find(card, "correct-save").addEventListener("click", function () {
        post(
          card,
          withRemember(card, {
            act: "correct",
            block: id,
            matter: find(card, "f-matter").value,
            description: find(card, "f-description").value,
            start: find(card, "f-start").value,
            end: find(card, "f-end").value,
          }),
          function () {
            reloadAt(id);
          }
        );
      });
      find(card, "writeoff-save").addEventListener("click", function () {
        post(card, { act: "write_off", block: id, reason: find(card, "f-reason").value }, function () {
          reloadAt(id);
        });
      });
      // Split, merge and undo change the blocks themselves; the page then opens the block they made or restored.
      var splitButton = find(card, "act-split");
      if (splitButton) {
        splitButton.addEventListener("click", function () {
          var shots = card.querySelectorAll(".shot");
          var capture = null;
          for (var i = 0; i < shots.length; i += 1) if (!shots[i].hidden) capture = shots[i].getAttribute("data-capture");
          if (capture === null) return;
          post(card, { act: "split", block: id, capture: capture }, function (json) {
            reloadAt(json.block || id);
          });
        });
      }
      find(card, "act-merge").addEventListener("click", function () {
        var next = nextLive(items, id);
        if (next === null) {
          find(card, "act-note").textContent = "There is no block after this one to merge with.";
          return;
        }
        post(card, { act: "merge", blocks: [id, next] }, function (json) {
          reloadAt(json.block || id);
        });
      });
      find(card, "act-undo").addEventListener("click", function () {
        post(card, { act: "undo", block: id }, function (json) {
          reloadAt(json.block || id);
        });
      });
    }

    // The fragment is the block id, then "?m=" and the matter filter a click's reload carries over,
    // then "&next" after an Approve. "&next" is dropped from the address at once, so a manual reload
    // stays on the block shown.
    var hash = location.hash.replace(/^#/, "");
    var advance = /&next$/.test(hash);
    if (advance) history.replaceState(null, "", "#" + hash.replace(/&next$/, ""));
    var wanted = hash.replace(/&next$/, "").split("?m=").map(decodeURIComponent);
    filter.value = wanted[1] || "";
    if (filter.selectedIndex < 0) filter.value = "";
    if (items.length > 0) {
      var start = byId[wanted[0]] ? wanted[0] : items[0].id;
      var onward = advance ? nextId(items, start, matter(), true, 1) : null;
      show(onward || start).then(function () {
        if (advance && onward === null && current === start) note.textContent = "No further block matches.";
      });
    }
    setInterval(refresh, 3000);
  })();
}
