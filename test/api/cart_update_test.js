(function (){
  'use strict';

  var express    = require("express")
    , bodyParser = require("body-parser")
    , chai       = require("chai")
    , chaiHttp   = require("chai-http")
    , expect     = chai.expect
    , cart       = require("../../api/cart")

  /* Negative or zero quantities would make the basket total negative; orders refuses to price those,
   * and the front-end refuses them before they ever reach carts. */
  describe("POST /cart/update quantity validation", function() {
    var app;

    before(function() {
      chai.use(chaiHttp);
      app = express();
      app.use(bodyParser.json());
      app.use(function (req, res, next) {
        req.cookies = {logged_in: "abc"};
        req.session = {customerId: "cust-1", id: "sess-1"};
        next();
      });
      app.use(cart);
    });

    [-20, -1, 0, 1.5, "abc", "", true].forEach(function (quantity) {
      it("refuses quantity " + JSON.stringify(quantity), function(done) {
        chai.request(app).post("/cart/update").send({id: "3395a43e-2d88-40de-b95f-e00e1502085b", quantity: quantity})
          .end(function (err, res) {
            expect(res).to.have.status(400);
            expect(res.body.message).to.contain("at least 1");
            done();
          });
      });
    });
  });
}());
