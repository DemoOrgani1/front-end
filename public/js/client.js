function login() {
    var username = $('#username-modal').val();
    var password = $('#password-modal').val();
    $.ajax({
        url: "login",
        type: "GET",
        async: false,
        success: function (data, textStatus, jqXHR) {
            $("#login-message").html('<div class="alert alert-success">Login successful.</div>');
            console.log('posted: ' + textStatus);
            console.log("logged_in cookie: " + $.cookie('logged_in'));
            setTimeout(function(){
                location.reload();
            }, 1500);
        },
        error: function (jqXHR, textStatus, errorThrown) {
            $("#login-message").html('<div class="alert alert-danger">Invalid login credentials.</div>');
            console.log('error: ' + JSON.stringify(jqXHR));
            console.log('error: ' + textStatus);
            console.log('error: ' + errorThrown);
        },
        beforeSend: function (xhr) {
            xhr.setRequestHeader("Authorization", "Basic " + btoa(username + ":" + password));
        }
    });
    return false;
}

function register() {
    var username = $('#register-username-modal').val();
    var email = $('#register-email-modal').val();
    var password = $('#register-password-modal').val();
    var firstName = $('#register-first-modal').val();
    var lastName = $('#register-last-modal').val();
    var postvals = JSON.stringify({
		"username": username,
		"password": password,
		"email": email,
		"firstName": firstName,
		"lastName": lastName
	});
	console.log(postvals);
    $.ajax({
        url: "register",
        type: "POST",
        async: false,
	data: postvals,
        success: function (data, textStatus, jqXHR) {
            $("#registration-message").html('<div class="alert alert-success">Registration and login successful.</div>');
            console.log('posted: ' + textStatus);
            console.log("logged_in cookie: " + $.cookie('logged_in'));
            setTimeout(function(){
                location.reload();
            }, 1500);
        },
        error: function (jqXHR, textStatus, errorThrown) {
            $("#registration-message").html('<div class="alert alert-danger">There was a problem with your registration: ' + errorThrown + '</div>');
            console.log('error: ' + JSON.stringify(jqXHR));
            console.log('error: ' + textStatus);
            console.log('error: ' + errorThrown);
        },
    });
    return false;
}

function logout() {
    $.removeCookie('logged_in');
    location.reload();
}

function setNewPageSize(value) {
    location.search = $.query.set("page", 1).set("size", value);
}

function setNewPage(value) {
    location.search = $.query.set("page", value);
}

function setNewTags(value) {
    location.search = $.query.set("tags", value);
}

function resetTags() {
    location.search = $.query.remove("tags");
}

/* ---- Premium membership ----
 * Members get 10% off and free shipping; the orders service does the real pricing. These helpers only
 * display status and member prices. ES5 only (the e2e tests run in PhantomJS). */
var PREMIUM_SHIPPING = 4.99;
var membershipCache;          // undefined = not loaded yet; null = logged out or unavailable
var membershipWaiting = null; // callbacks waiting for the in-flight request

/* Calls back with the logged-in customer's membership status, or null when logged out / unavailable.
 * One request per page, shared by every caller. */
function loadMembership(callback) {
    if (!$.cookie('logged_in')) {
        return callback(null);
    }
    if (membershipCache !== undefined) {
        return callback(membershipCache);
    }
    if (membershipWaiting) {
        membershipWaiting.push(callback);
        return;
    }
    membershipWaiting = [callback];
    $.ajax({
        url: "/membership",
        type: "GET",
        dataType: "json",
        success: function (data) {
            finishMembership(data);
        },
        error: function () {
            finishMembership(null);
        }
    });
}

function finishMembership(status) {
    membershipCache = status;
    var waiting = membershipWaiting || [];
    membershipWaiting = null;
    for (var i = 0; i < waiting.length; i++) {
        waiting[i](status);
    }
}

/* Joins (join = true) or cancels Premium for the logged-in customer; calls back (error, status). */
function setMembership(join, callback) {
    $.ajax({
        url: "/membership",
        type: join ? "POST" : "DELETE",
        dataType: "json",
        success: function (status) {
            membershipCache = status;
            callback(null, status);
        },
        error: function (jqXHR) {
            callback((jqXHR.responseJSON && jqXHR.responseJSON.message) || "Could not update Premium membership.");
        }
    });
}

/* Price after the 10% member discount, rounded to cents like the orders service (half up). Works in whole
 * cents so prices like 1.15 round the same way as the server (discount 0.12, price 1.03). */
function memberPrice(price) {
    var cents = Math.round(price * 100);
    var discountCents = Math.floor(cents / 10 + 0.5);
    return (cents - discountCents) / 100;
}

/* Fills every .premium-price[data-price] under root: members see their price, logged-in non-members
 * see what members pay. Nothing is shown when logged out. */
function showMemberPrices(root) {
    loadMembership(function (status) {
        if (!status) {
            return;
        }
        $(root || document).find('.premium-price').each(function () {
            var price = parseFloat($(this).attr('data-price'));
            if (isNaN(price)) {
                return;
            }
            var text = '$' + memberPrice(price).toFixed(2);
            if (status.premium) {
                $(this).empty().append($('<strong class="text-success">').text('Premium price ' + text));
            } else {
                $(this).empty().append($('<small class="text-muted">').text('Premium members pay ' + text));
            }
        });
    });
}

/* The coupon applied in the basket, kept for this browser tab until the order is placed. */
function getAppliedCoupon() {
    try {
        return window.sessionStorage.getItem('coupon');
    } catch (e) {
        return null;
    }
}

function setAppliedCoupon(code) {
    try {
        if (code) {
            window.sessionStorage.setItem('coupon', code);
        } else {
            window.sessionStorage.removeItem('coupon');
        }
    } catch (e) {
        // sessionStorage unavailable (e.g. private mode); the coupon just won't persist across reloads.
    }
}

function order() {
    if (!$.cookie('logged_in')) {
        $("#user-message").html('<div class="alert alert-danger alert-dismissible" role="alert"><button type="button" class="close" data-dismiss="alert" aria-label="Close"><span aria-hidden="true">&times;</span></button> You must be logged in to place an order.</div>');
        return false;
    }

    var success = false;
    var coupon = getAppliedCoupon();
    $.ajax({
        url: "orders",
        type: "POST",
        async: false,
        contentType: "application/json; charset=utf-8",
        data: JSON.stringify(coupon ? {coupon: coupon} : {}),
        success: function (data, textStatus, jqXHR) {
            if (jqXHR.status == 201) {
                console.log("Order placed.");
                $("#user-message").html('<div class="alert alert-success alert-dismissible" role="alert"><button type="button" class="close" data-dismiss="alert" aria-label="Close"><span aria-hidden="true">&times;</span></button> Order placed.</div>');
                setAppliedCoupon(null);
                deleteCart();
                success = true;
            }
        },
        error: function (jqXHR, textStatus, errorThrown) {
            var response_payload = {};
            try {
                response_payload = JSON.parse(jqXHR.responseText) || {};
            } catch (e) {
                response_payload = {};
            }
            console.log('error: ' + jqXHR.responseText);
            // 406: refused (coupon, basket, out of stock); 503: stock couldn't be checked. Others: generic.
            var message = (jqXHR.status == 406 || jqXHR.status == 503) && response_payload.message
                ? response_payload.message : "Something went wrong. Please try again.";
            // The message can contain shopper input (e.g. a coupon code), so insert it as text, never as HTML.
            $("#user-message").html('<div class="alert alert-danger alert-dismissible" role="alert"><button type="button" class="close" data-dismiss="alert" aria-label="Close"><span aria-hidden="true">&times;</span></button> Error placing order. <span class="order-error-message"></span></div>');
            $("#user-message .order-error-message").text(message);
        }
    });
    return success;
}

/* The {message} of an error response, whether or not jQuery parsed it; otherwise the fallback. */
function messageFrom(jqXHR, fallback) {
    if (jqXHR.responseJSON && jqXHR.responseJSON.message) {
        return jqXHR.responseJSON.message;
    }
    try {
        var parsed = JSON.parse(jqXHR.responseText);
        if (parsed && parsed.message) {
            return parsed.message;
        }
    } catch (e) {
        // not JSON
    }
    return fallback;
}

/* Shows a message to the shopper: in #user-message when the page has one, otherwise as an alert. */
function showUserMessage(message, kind) {
    var box = $('#user-message');
    if (!box.length) {
        window.alert(message);
        return;
    }
    var alert = $('<div class="alert alert-dismissible" role="alert">' +
        '<button type="button" class="close" data-dismiss="alert" aria-label="Close"><span aria-hidden="true">&times;</span></button> </div>');
    alert.addClass(kind === 'success' ? 'alert-success' : 'alert-danger');
    alert.append(document.createTextNode(message));
    box.empty().append(alert);
}

/* ---- Stock ----
 * Socks carry their stock as `count`. Pages mark stock elements with data-stock and the matching
 * Add to cart link with class add-to-cart inside the same .stock-scope element. */
var LOW_STOCK = 5;

function stockLabel(count) {
    if (typeof count !== 'number' || isNaN(count)) {
        return null;
    }
    if (count <= 0) {
        return {text: 'Out of stock', css: 'text-danger', soldOut: true};
    }
    if (count <= LOW_STOCK) {
        return {text: 'Only ' + count + ' left', css: 'text-warning', soldOut: false};
    }
    return null;
}

/* Fills every [data-stock] under root, and disables the Add to cart link next to sold-out socks. */
function showStock(root) {
    $(root || document).find('[data-stock]').addBack('[data-stock]').each(function () {
        var label = stockLabel(parseInt($(this).attr('data-stock'), 10));
        $(this).empty();
        if (!label) {
            return;
        }
        $(this).append($('<strong>').addClass(label.css).text(label.text));
        if (label.soldOut) {
            $(this).closest('.stock-scope').find('.add-to-cart')
                .addClass('disabled').attr('aria-disabled', 'true').attr('onclick', 'return false;')
                .attr('title', 'Out of stock');
        }
    });
}

/* Order status as shown to the shopper. Orders saved before statuses existed count as shipped. */
function orderStatusLabel(status) {
    if (status === 'PLACED') {
        return {text: 'Placed', css: 'label-info'};
    }
    if (status === 'CANCELLED') {
        return {text: 'Cancelled', css: 'label-default'};
    }
    return {text: 'Shipped', css: 'label-success'};
}

function deleteCart() {
    $.ajax({
        url: "cart",
        type: "DELETE",
        async: true,
        success: function (data, textStatus, jqXHR) {
            console.log("Cart deleted.");
        },
        error: function (jqXHR, textStatus, errorThrown) {
            console.log('error: ' + JSON.stringify(jqXHR));
            console.log('error: ' + textStatus);
            console.log('error: ' + errorThrown);
        }
    });
}

function addToCart(id) {
    console.log("Sending request to add to cart: " + id);
    $.ajax({
        url: "cart",
        type: "POST",
        data: JSON.stringify({"id": id}),
        success: function (data, textStatus, jqXHR) {
            console.log('Item added: ' + id + ', ' + textStatus);
            location.reload();
        },
        error: function (jqXHR, textStatus, errorThrown) {
            console.error('Could not add item: ' + id + ', due to: ' + textStatus + ' | ' + errorThrown);
            // e.g. 409 "Holy is out of stock." / "Only 1 of Holy left."
            showUserMessage(messageFrom(jqXHR, "Could not add this sock to your basket."));
        }
    });
    return false;
}

// function update To Cart(itemId, quantity, callback)
// cart/update request sent to frontend server (index.js - app.post("/cart/update" function...)
function updateToCart(id, quantity, next) {

	console.log("Sending request to update cart: item: " + id + " quantity: " + quantity);
    $.ajax({
        url: "cart/update",
        type: "POST",
        data: JSON.stringify({"id": id, "quantity": quantity}),
        success: function (data, textStatus, jqXHR) {
            console.log('Item updated: ' + id + ', ' + textStatus);
            next();
        },
        error: function (jqXHR, textStatus, errorThrown) {
            console.error('Could not update item: ' + id + ', due to: ' + textStatus + ' | ' + errorThrown);
            // Pass the reason on (e.g. "Quantity must be a whole number of at least 1.") so the page can show it.
            next((jqXHR.responseJSON && jqXHR.responseJSON.message) || "Could not update an item in your basket.");
        }
    });
}

function username(id, callback) {
    console.log("Requesting user account information " + id);
    $.ajax({
        url: "customers/" + id,
        type: "GET",
        success: function (data, textStatus, jqXHR) {
            json = JSON.parse(data);
            if (json.status_code !== 500) {
                callback(json.firstName + " " + json.lastName);
            } else {
                console.error('Could not get user information: ' + id + ', due to: ' + json.status_text + ' | ' + json.error);
                return callback(undefined);
            }
        },
        error: function (jqXHR, textStatus, errorThrown) {
            console.error('Could not get user information: ' + id + ', due to: ' + textStatus + ' | ' + errorThrown);
        }
    });
}

function address() {
    var data = {
        "number": $("#form-number").val(),
        "street": $("#form-street").val(),
        "city": $("#form-city").val(),
        "postcode": $("#form-post-code").val(),
        "country": $("#form-country").val()
    };
    $.ajax({
        url: "addresses",
        type: "POST",
        async: false,
        data: JSON.stringify(data),
        success: function (data, textStatus, jqXHR) {
            location.reload();
        },
        error: function (jqXHR, textStatus, errorThrown) {
            $("#user-message").html('<div class="alert alert-danger alert-dismissible" role="alert"><button type="button" class="close" data-dismiss="alert" aria-label="Close"><span aria-hidden="true">&times;</span></button> Error saving the address. ' + errorThrown + '</div>');
            console.log('error: ' + JSON.stringify(jqXHR));
            console.log('error: ' + textStatus);
            console.log('error: ' + errorThrown);
        },
    });
    return false;
}

function card() {
    var data = {
        "longNum": $("#form-card-number").val(),
        "expires": $("#form-expires").val(),
        "ccv": $("#form-ccv").val()
    };
    $.ajax({
        url: "cards",
        type: "POST",
        async: false,
        data: JSON.stringify(data),
        success: function (data, textStatus, jqXHR) {
            location.reload();
        },
        error: function (jqXHR, textStatus, errorThrown) {
            $("#user-message").html('<div class="alert alert-danger alert-dismissible" role="alert"><button type="button" class="close" data-dismiss="alert" aria-label="Close"><span aria-hidden="true">&times;</span></button> Error saving the creditcard. ' + errorThrown + '</div>');
            console.log('error: ' + JSON.stringify(jqXHR));
            console.log('error: ' + textStatus);
            console.log('error: ' + errorThrown);
        },
    });
    return false;
}
