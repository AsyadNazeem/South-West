<template>
  <div class="item-form-page">
    <div class="form-header">
      <div>
        <h1>
          {{ isEditMode ? "Edit Item" : "Add Item" }}
        </h1>

        <p>
          {{
            isEditMode
                ? "Update the item information."
                : "Create a new product/item in the system."
          }}
        </p>
      </div>

      <button type="button" class="btn-secondary" @click="goBack">
        Cancel
      </button>
    </div>

    <section
        v-if="isEditMode && loadedProduct && !loadedProduct.retired && hasPermission('products.delete')"
        class="form-section retirement-section"
    >
      <details class="retirement-details">
        <summary>
          <span class="retirement-icon" aria-hidden="true">!</span>
          <span class="retirement-summary-text">
            <strong>Retire this product</strong>
            <small>Use this only when the product is being discontinued permanently.</small>
          </span>
          <span class="retirement-chevron" aria-hidden="true">⌄</span>
        </summary>

        <div class="retirement-body">
          <div class="retirement-warning">
            <strong>This action is permanent.</strong>
            <p>The product will be removed from the online store. Existing orders and product history will be kept.</p>
            <p>Only want to hide the product temporarily? Use the <strong>Active</strong> switch and save the item instead.</p>
          </div>

          <div class="retirement-product">
            <span>Product to retire</span>
            <strong>{{ loadedProduct.name }}</strong>
          </div>

          <fieldset class="retirement-options" :disabled="retiring || loading || pageLoading">
            <legend>What should happen to the old product link?</legend>
            <label class="retirement-choice">
              <input type="radio" name="retirement-mode" v-model="replacementMode" value="none" />
              <span><strong>No replacement</strong><small>The old link will no longer open a product page.</small></span>
            </label>
            <label class="retirement-choice">
              <input type="radio" name="retirement-mode" v-model="replacementMode" value="replace" />
              <span><strong>Send customers to an equivalent product</strong><small>Choose a suitable replacement from the online store.</small></span>
            </label>

            <template v-if="replacementMode === 'replace'">
              <div class="retirement-search">
                <label for="retirement-search-input">Find replacement product</label>
                <div class="retirement-search-row">
                  <input id="retirement-search-input" v-model.trim="replacementSearch" type="search"
                    placeholder="Enter product name or brand" maxlength="120" autocomplete="off"
                    @keydown.enter.prevent="searchReplacementProducts" />
                  <button type="button" class="retirement-search-button"
                    :disabled="replacementSearching || replacementSearch.length < 2"
                    @click="searchReplacementProducts">
                    {{ replacementSearching ? 'Searching…' : 'Search' }}
                  </button>
                </div>
                <p v-if="replacementSearchMessage" role="status" class="retirement-search-message">{{ replacementSearchMessage }}</p>
                <div v-if="replacementOptions.length" class="retirement-result">
                  <label for="replacement-product">Select a replacement</label>
                  <select id="replacement-product" v-model="replacementId" :disabled="replacementSearching">
                    <option value="">Choose a product</option>
                    <option v-for="candidate in replacementOptions" :key="candidate.public_id" :value="candidate.public_id">
                      {{ candidate.item_name }}{{ candidate.item_code ? ' (' + candidate.item_code + ')' : '' }}
                    </option>
                  </select>
                </div>
              </div>

              <label v-if="replacementId" class="retirement-choice retirement-confirmation">
                <input v-model="replacementApproved" type="checkbox" />
                <span><strong>I confirm this is a genuinely equivalent replacement.</strong><small>Customers following the old link will be sent to this product.</small></span>
              </label>
            </template>
          </fieldset>

          <div class="retirement-footer">
            <p>Unsaved changes will not be saved. You will be asked to confirm once more before the product is retired.</p>
            <button type="button" class="retirement-danger-button"
              :disabled="!retirementReady || retiring || loading || pageLoading || replacementSearching"
              @click="retireProduct">
              {{ retiring ? 'Retiring…' : 'Retire product permanently' }}
            </button>
          </div>
        </div>
      </details>
    </section>

    <section
        v-if="loadedProduct?.retired"
        class="form-section"
        role="status"
    >
      <strong>Permanently retired product</strong>
      <p>
        This product is retained for historical records.
        It cannot be renamed or reactivated.
      </p>
    </section>

    <form @submit.prevent="submitForm" class="item-form">

      <!-- Basic Information -->
      <section class="form-section">
        <div class="section-header">
          <h2>Basic Information</h2>
          <p>Enter the main information about the item.</p>
        </div>

        <div class="form-grid">

        <div class="form-group">
  <label for="item_code">
    Item Code
  </label>

  <input
    id="item_code"
    v-model="form.item_code"
    type="text"
    placeholder="Generated automatically when saved"
    readonly
  />

  <small>Automatically generated by the system.</small>
</div>

          <div class="form-group">

            <label for="item_name">
              Item Name <span>*</span>
            </label>

            <input
                id="item_name"
                v-model="form.item_name"
                type="text"
                placeholder="e.g. Dell Laptop 15.6 inch"
                required
            />
          </div>

          <div class="form-group searchable-select-group">

            <label>
              Category
            </label>

            <div class="searchable-select">

              <input
                  v-model="categorySearch"
                  type="text"
                  placeholder="Search category..."
                  autocomplete="off"
                  @focus="showCategoryDropdown = true"
                  @input="showCategoryDropdown = true"
                  @blur="closeCategoryDropdown"
                  @keydown.esc="closeCategoryDropdown"
              />

              <button
                  v-if="categorySearch"
                  type="button"
                  class="clear-search"
                  @click="clearCategory"
              >
                ×
              </button>

              <div
                  v-if="showCategoryDropdown"
                  class="searchable-dropdown"
                  @mousedown.prevent
              >

                <div
                    v-if="filteredCategories.length === 0"
                    class="dropdown-empty"
                >
                  No categories found.
                </div>

                <div
                    v-for="category in filteredCategories"
                    :key="category.id"
                    class="dropdown-option"
                    @mousedown.prevent="selectCategory(category)"
                >
                  {{ category.name }}
                </div>

              </div>

            </div>

            <!-- Register New Category -->
            <button
                type="button"
                class="quick-create-button"
                @click="openCategoryModal"
            >
              + Register New Category
            </button>

          </div>

          <div class="form-group searchable-select-group">

            <label>
              Brand
            </label>

            <div class="searchable-select">

              <input
                  v-model="brandSearch"
                  type="text"
                  placeholder="Search brand..."
                  autocomplete="off"
                  @focus="showBrandDropdown = true"
                  @input="showBrandDropdown = true"
                  @blur="closeBrandDropdown"
                  @keydown.esc="closeBrandDropdown"
              />

              <button
                  v-if="brandSearch"
                  type="button"
                  class="clear-search"
                  @click="clearBrand"
              >
                ×
              </button>

              <div
                  v-if="showBrandDropdown"
                  class="searchable-dropdown"
                  @mousedown.prevent
              >

                <div
                    v-if="filteredBrands.length === 0"
                    class="dropdown-empty"
                >
                  No brands found.
                </div>

                <div
                    v-for="brand in filteredBrands"
                    :key="brand.id"
                    class="dropdown-option"
                    @mousedown.prevent="selectBrand(brand)"
                >
                  {{ brand.name }}
                </div>

              </div>

            </div>

            <!-- Register New Brand -->
            <button
                type="button"
                class="quick-create-button"
                @click="openBrandModal"
            >
              + Register New Brand
            </button>

          </div>

          <div class="form-group">

            <label for="unit_id">
              Unit of Measure
            </label>

            <select
                id="unit_id"
                v-model="form.unit_id"
            >
              <option value="">
                Select Unit
              </option>

              <option
                  v-for="unit in units"
                  :key="unit.id"
                  :value="unit.id"
              >
                {{ unit.name }}
              </option>
            </select>

            <!-- Register New Unit -->
            <button
                type="button"
                class="quick-create-button"
                @click="openUnitModal"
            >
              + Register New Unit
            </button>

          </div>

          <div class="form-group searchable-select-group">

            <label>
              Item Type
            </label>

            <div class="searchable-select">

              <input
                  v-model="itemTypeSearch"
                  type="text"
                  placeholder="Search item type..."
                  autocomplete="off"
                  @focus="showItemTypeDropdown = true"
                  @input="showItemTypeDropdown = true"
                  @blur="closeItemTypeDropdown"
                  @keydown.esc="closeItemTypeDropdown"
              />

              <button
                  v-if="itemTypeSearch"
                  type="button"
                  class="clear-search"
                  @click="clearItemType"
              >
                ×
              </button>

              <div
                  v-if="showItemTypeDropdown"
                  class="searchable-dropdown"
                  @mousedown.prevent
              >

                <div
                    v-if="filteredItemTypes.length === 0"
                    class="dropdown-empty"
                >
                  No item types found.
                </div>

                <div
                    v-for="itemType in filteredItemTypes"
                    :key="itemType.id"
                    class="dropdown-option"
                    @mousedown.prevent="selectItemType(itemType)"
                >
                  {{ itemType.name }}
                </div>

              </div>

            </div>

          </div>


        <div class="form-group">
  <label for="warranty_id">Warranty</label>

  <select
    id="warranty_id"
    v-model="form.warranty_id"
  >
    <option value="">No Warranty</option>

    <option
      v-for="warranty in availableWarranties"
      :key="warranty.id"
      :value="warranty.id"
    >
      {{ warranty.name }} ({{ formatWarrantyDuration(warranty) }})
    </option>
  </select>

  <button
    type="button"
    class="quick-create-button"
    @click="openWarrantyModal"
  >
    + Create New Warranty
  </button>
</div>

        </div>
      </section>

      <!-- Description -->
      <section class="form-section">
        <div class="section-header">
          <h2>Description</h2>
          <p>Add additional information about the item.</p>
        </div>

        <div class="form-group">
          <label for="description">Description</label>

     <RichTextEditor v-model="form.description" />
        </div>
      </section>

      <!-- Shipping Weight -->
      <section class="form-section">
        <div class="section-header">
          <h2>Shipping Information</h2>
          <p>Select a predefined weight range or enter a custom range.</p>
        </div>

        <div class="form-grid">
          <div class="form-group">
            <label for="shipping_weight_range">
              Shipping Weight Range <span>*</span>
            </label>

            <select
              id="shipping_weight_range"
              v-model="form.shipping_weight_range"
              @change="form.shipping_weight_range_changed = form.shipping_weight_range !== 'preserve'"
              required
            >
              <option value="">Select shipping weight range</option>
              <option
                v-if="
                  isEditMode &&
                  (
                    !form.shipping_weight_range ||
                    form.shipping_weight_range === 'preserve'
                  )
                "
                value="preserve"
              >
                Preserve existing shipping weight
              </option>
              <option value="0.5">Below 1 kg</option>
              <option value="1.5">1 kg to below 2 kg</option>
              <option value="2.5">2 kg to below 3 kg</option>
              <option value="3.5">3 kg to below 4 kg</option>
              <option value="4.5">4 kg to below 5 kg</option>
              <option value="custom">Add custom weight range</option>
            </select>
          </div>

          <template v-if="form.shipping_weight_range === 'custom'">
            <div class="form-group">
              <label for="shipping_weight_min">
                Minimum Weight (kg) <span>*</span>
              </label>

              <input
                id="shipping_weight_min"
                v-model.number="form.shipping_weight_min"
                type="number"
                min="0"
                step="0.001"
                placeholder="e.g. 5"
                required
                @input="form.shipping_weight_range_changed = true"
              />
            </div>

            <div class="form-group">
              <label for="shipping_weight_max">
                Maximum Weight (kg) <span>*</span>
              </label>

              <input
                id="shipping_weight_max"
                v-model.number="form.shipping_weight_max"
                type="number"
                min="0"
                step="0.001"
                placeholder="e.g. 6"
                required
                @input="form.shipping_weight_range_changed = true"
              />
            </div>

            <div class="form-group">
              <small>
                The estimated shipping weight is calculated using the midpoint
                of the selected range.
              </small>

              <small
                v-if="
                  Number.isFinite(Number(form.shipping_weight_min)) &&
                  Number.isFinite(Number(form.shipping_weight_max)) &&
                  form.shipping_weight_max > form.shipping_weight_min &&
                  form.shipping_weight_min >= 0
                "
              >
                Estimated weight:
                {{ ((form.shipping_weight_min + form.shipping_weight_max) / 2).toFixed(3) }} kg
              </small>
            </div>
          </template>

          <div v-else class="form-group">
            <small>
              The selected range is converted into an estimated weight for
              delivery charge calculation.
            </small>
          </div>
        </div>
      </section>

      <!-- Item Condition -->
      <section class="form-section">
        <div class="section-header">
          <h2>Item Condition</h2>
          <p>Specify the condition of the item.</p>
        </div>

        <div class="form-grid">

          <div class="form-group">
            <label for="condition">
              Condition <span>*</span>
            </label>

            <select
                id="condition"
                v-model="form.condition"
                required
            >
              <option value="new">New</option>
              <option value="used">Used</option>
              <option value="refurbished">Refurbished</option>
              <option value="open_box">Open Box</option>
              <option value="damaged">Damaged</option>
            </select>
          </div>

          <div class="form-group checkbox-group">
            <label>
              <input
                  v-model="form.is_serialized"
                  type="checkbox"
              />

              <span>
                Serialized Item
              </span>
            </label>

            <small>
              Enable this when each individual unit has a unique serial number.
            </small>
          </div>

        </div>
      </section>

      <!-- Status -->
      <section class="form-section">
        <div class="section-header">
          <h2>Status</h2>
          <p>Control whether this item is available in the system.</p>
        </div>

        <div class="checkbox-group">
          <label>
            <input
                v-model="form.is_active" :disabled="loadedProduct?.retired || retiring || loading"
                type="checkbox"
            />

            <span>Active Item</span>
          </label>

          <small>
            Inactive items will not be available for normal selling operations.
          </small>
        </div>

        <div class="checkbox-group">
          <label>
            <input
              v-model="form.is_new"
              type="checkbox"
            />
            <span>Mark as New</span>
          </label>

          <small>
            Show a NEW! badge on customer-facing product cards and details.
          </small>

          <div v-if="form.is_new" style="margin-top: 12px;">
            <label for="new-label-duration">
              NEW Label Duration
            </label>

            <select
              id="new-label-duration"
              v-model="form.new_label_duration"
              class="form-control"
            >
              <option value="14_days">2 Weeks</option>
              <option value="1_month">1 Month</option>
              <option value="2_months">2 Months</option>
            </select>

            <small>
              The NEW badge automatically expires after this period.
            </small>

            <small
              v-if="isEditMode && form.new_label_expires_at_ms"
              style="display: block; margin-top: 8px;"
            >
              Current expiry:
              {{ new Date(Number(form.new_label_expires_at_ms)).toLocaleString("en-LK") }}
            </small>

            <div
              v-if="isEditMode && form.new_label_expires_at_ms &&
                Number(form.new_label_expires_at_ms) <= Date.now()"
              style="margin-top: 12px;"
            >
              <small style="display: block; margin-bottom: 8px;">
                This NEW label has expired.
              </small>

              <button
                type="button"
                class="btn-secondary"
                :disabled="form.reactivate_new_label"
                @click="form.reactivate_new_label = true"
              >
                {{ form.reactivate_new_label
                  ? 'Renewal selected. Save to apply.'
                  : 'Renew NEW Label' }}
              </button>
            </div>
          </div>
        </div>
      </section>


      <!-- Actions -->
      <div class="form-actions">
        <button
            type="button"
            class="btn-secondary"
            @click="goBack"
        >
          Cancel
        </button>

        <button
            type="submit"
            class="btn-primary"
            :disabled="loading || retiring || pageLoading || loadedProduct?.retired"
        >
          {{
            loading
                ? (isEditMode ? "Updating..." : "Creating...")
                : (isEditMode ? "Update Item" : "Create Item")
          }}
        </button>
      </div>

    </form>

    <!-- Category Modal -->
    <div
        v-if="showCategoryModal"
        class="modal-overlay"
        @click.self="closeCategoryModal"
    >
      <div class="modal-container">

        <div class="modal-header">
          <div>
            <h2>Register New Category</h2>
            <p>
              Add a new category without leaving the item registration page.
            </p>
          </div>

          <button
              type="button"
              class="modal-close"
              @click="closeCategoryModal"
          >
            ×
          </button>
        </div>

        <div class="modal-body">

          <div class="form-group">
            <label for="new-category-name">
              Category Name
              <span>*</span>
            </label>

            <input
                id="new-category-name"
                v-model="newCategory.name"
                type="text"
                placeholder="e.g. Laptop Accessories"
                maxlength="100"
            />
          </div>

          <div class="form-group">
            <label for="new-category-description">
              Description
            </label>

            <textarea
                id="new-category-description"
                v-model="newCategory.description"
                rows="4"
                maxlength="255"
                placeholder="Describe this category..."
            ></textarea>
          </div>

          <div class="form-group">
            <label for="new-category-parent">
              Parent Category
            </label>

            <select
                id="new-category-parent"
                v-model="newCategory.parent_id"
            >
              <option :value="null">
                None
              </option>

              <option
                  v-for="category in categories"
                  :key="category.id"
                  :value="category.id"
              >
                {{ category.name }}
              </option>
            </select>
          </div>

        </div>

        <div class="modal-footer">
          <button
              type="button"
              class="btn-secondary"
              @click="closeCategoryModal"
          >
            Cancel
          </button>

          <button
              type="button"
              class="btn-primary"
              :disabled="modalSaving"
              @click="submitCategory"
          >
            {{ modalSaving ? 'Saving...' : 'Register Category' }}
          </button>
        </div>

      </div>
    </div>

  </div>

  <!-- Brand Modal -->
  <div
      v-if="showBrandModal"
      class="modal-overlay"
      @click.self="closeBrandModal"
  >
    <div class="modal-container">

      <div class="modal-header">
        <div>
          <h2>Register New Brand</h2>
          <p>
            Add a new brand without leaving the item registration page.
          </p>
        </div>

        <button
            type="button"
            class="modal-close"
            @click="closeBrandModal"
        >
          ×
        </button>
      </div>

      <div class="modal-body">

        <div class="form-group">
          <label for="new-brand-name">
            Brand Name
            <span>*</span>
          </label>

          <input
              id="new-brand-name"
              v-model="newBrand.name"
              type="text"
              placeholder="e.g. Logitech"
              maxlength="100"
          />
        </div>

        <div class="form-group">
          <label for="new-brand-description">
            Description
          </label>

          <textarea
              id="new-brand-description"
              v-model="newBrand.description"
              rows="4"
              maxlength="255"
              placeholder="Describe this brand..."
          ></textarea>
        </div>

      </div>

      <div class="modal-footer">
        <button
            type="button"
            class="btn-secondary"
            @click="closeBrandModal"
        >
          Cancel
        </button>

        <button
            type="button"
            class="btn-primary"
            :disabled="modalSaving"
            @click="submitBrand"
        >
          {{ modalSaving ? 'Saving...' : 'Register Brand' }}
        </button>
      </div>

    </div>
  </div>

  <!-- Unit Modal -->
  <div
      v-if="showUnitModal"
      class="modal-overlay"
      @click.self="closeUnitModal"
  >
    <div class="modal-container">

      <div class="modal-header">
        <div>
          <h2>Register New Unit of Measure</h2>
          <p>
            Add a new unit without leaving the item registration page.
          </p>
        </div>

        <button
            type="button"
            class="modal-close"
            @click="closeUnitModal"
        >
          ×
        </button>
      </div>

      <div class="modal-body">

        <div class="form-group">
          <label for="new-unit-name">
            Unit Name
            <span>*</span>
          </label>

          <input
              id="new-unit-name"
              v-model="newUnit.name"
              type="text"
              placeholder="e.g. Piece"
              maxlength="100"
          />
        </div>

        <div class="form-group">
          <label for="new-unit-description">
            Description
          </label>

          <textarea
              id="new-unit-description"
              v-model="newUnit.description"
              rows="4"
              maxlength="255"
              placeholder="Describe this unit..."
          ></textarea>
        </div>

      </div>

      <div class="modal-footer">
        <button
            type="button"
            class="btn-secondary"
            @click="closeUnitModal"
        >
          Cancel
        </button>

        <button
            type="button"
            class="btn-primary"
            :disabled="modalSaving"
            @click="submitUnit"
        >
          {{ modalSaving ? 'Saving...' : 'Register Unit' }}
        </button>
      </div>

    </div>
  </div>


<!-- Quick Create Warranty Modal -->
<div
  v-if="showWarrantyModal"
  class="modal-overlay"
  @click.self="closeWarrantyModal"
>
  <div class="modal-container">
    <div class="modal-header">
      <div>
        <h2>Register New Warranty</h2>
        <p>
          Add a new warranty without leaving item registration.
        </p>
      </div>

      <button
        type="button"
        class="modal-close"
        aria-label="Close warranty modal"
        @click="closeWarrantyModal"
      >
        ×
      </button>
    </div>

    <div class="modal-body">
      <div class="form-group">
        <label for="new-warranty-name">
          Warranty Name <span>*</span>
        </label>

        <input
          id="new-warranty-name"
          v-model="newWarranty.name"
          type="text"
          maxlength="100"
          placeholder="e.g. 1 Year Manufacturer Warranty"
          required
        />
      </div>

      <div class="form-group">
        <label for="new-warranty-duration">
          Duration <span>*</span>
        </label>

        <input
          id="new-warranty-duration"
          v-model="newWarranty.duration_value"
          type="number"
          min="0"
          step="1"
          required
        />
      </div>

      <div class="form-group">
        <label for="new-warranty-unit">
          Duration Unit <span>*</span>
        </label>

        <select
          id="new-warranty-unit"
          v-model="newWarranty.duration_unit"
          required
        >
          <option value="Days">Days</option>
          <option value="Months">Months</option>
          <option value="Years">Years</option>
        </select>
      </div>

      <div class="form-group">
        <label for="new-warranty-description">
          Description
        </label>

        <textarea
          id="new-warranty-description"
          v-model="newWarranty.description"
          rows="4"
          maxlength="255"
          placeholder="Describe what this warranty covers..."
        ></textarea>
      </div>

      <p class="modal-hint">
        The warranty code will be generated automatically.
      </p>
    </div>

    <div class="modal-footer">
      <button
        type="button"
        class="btn-secondary"
        :disabled="modalSaving"
        @click="closeWarrantyModal"
      >
        Cancel
      </button>

      <button
        type="button"
        class="btn-primary"
        :disabled="modalSaving"
        @click="submitWarranty"
      >
        {{ modalSaving ? 'Saving...' : 'Register Warranty' }}
      </button>
    </div>
  </div>
</div>

</template>


<script setup>
import {computed, onMounted, ref, watch} from "vue"
import {useRoute, useRouter} from "vue-router"
import api from "@/api/axios"
import { hasPermission } from "@/auth/authorization"

const replacementId = ref('')
const replacementApproved = ref(false)
const retiring = ref(false)
const loadedProduct = ref(null)
const replacementMode = ref('')
const replacementSearch = ref('')
const replacementOptions = ref([])
const replacementSearching = ref(false)
const replacementSearchMessage = ref('')
let replacementSearchSequence = 0

const retirementReady = computed(() =>
  replacementMode.value === 'none'
    ? replacementId.value === ''
    : replacementMode.value === 'replace' &&
      replacementApproved.value &&
      replacementOptions.value.some(candidate => candidate.public_id === replacementId.value)
)

function resetReplacementSearch() {
  replacementSearchSequence++
  replacementOptions.value = []
  replacementId.value = ''
  replacementApproved.value = false
  replacementSearching.value = false
  replacementSearchMessage.value = ''
}

watch(replacementMode, () => {
  replacementSearch.value = ''
  resetReplacementSearch()
}, { flush: 'sync' })
watch(replacementSearch, resetReplacementSearch, { flush: 'sync' })

async function searchReplacementProducts() {
  if (replacementMode.value !== 'replace' || retiring.value || loading.value || pageLoading.value || replacementSearching.value) return
  const search = replacementSearch.value.trim()
  if (search.length < 2) return
  const product = loadedProduct.value
  resetReplacementSearch()
  const sequence = replacementSearchSequence
  replacementSearching.value = true
  try {
    const { data } = await api.get('/store/products', {
      params: { paginate: '1', limit: '20', search, sort: 'name_asc' }
    })
    if (sequence !== replacementSearchSequence || loadedProduct.value !== product) return
    if (!Array.isArray(data?.data)) throw new Error('Unexpected product search response')
    replacementOptions.value = [...new Map(data.data.filter(candidate =>
      typeof candidate.public_id === 'string' && publicIdPattern.test(candidate.public_id) &&
      candidate.public_id.toLowerCase() !== product?.publicId?.toLowerCase() &&
      typeof candidate.item_name === 'string' && candidate.item_name.trim()
    ).map(candidate => [candidate.public_id, candidate])).values()]
    replacementSearchMessage.value = replacementOptions.value.length
      ? 'Select the matching product below.' + (data.pagination?.hasMore ? ' Refine your search for more specific results.' : '')
      : 'No suitable products found. Try a different product name.'
  } catch {
    if (sequence === replacementSearchSequence) replacementSearchMessage.value = 'Unable to search products. Please try again.'
  } finally {
    if (sequence === replacementSearchSequence) replacementSearching.value = false
  }
}

const publicIdPattern =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

watch(replacementId, () => {
  replacementApproved.value = false
})

async function retireProduct() {
  const product = loadedProduct.value

  if (
      !isEditMode.value ||
      !product ||
      product.retired ||
      String(product.id) !== String(itemId.value) ||
      !hasPermission('products.delete') ||
      pageLoading.value ||
      loading.value ||
      retiring.value ||
      replacementSearching.value ||
      !retirementReady.value
  ) return

  const target = replacementId.value.trim().toLowerCase()

  if (target && !publicIdPattern.test(target)) {
    alert('Please select a valid replacement product.')
    return
  }

  if (target && target === product.publicId.toLowerCase()) {
    alert('A product cannot replace itself.')
    return
  }

  if (target && !replacementApproved.value) {
    alert('Confirm that the replacement is equivalent.')
    return
  }

  retiring.value = true

  try {
    let consequence = 'The product URL will be permanently retired without a replacement.'

    if (target) {
      const { data } = await api.get('/store/products', {
        params: { publicId: target }
      })

      const matches = Array.isArray(data?.data)
          ? data.data.filter(candidate =>
              candidate.public_id?.toLowerCase() === target
          )
          : []

      if (matches.length !== 1) {
        alert('The replacement must be an eligible storefront product.')
        return
      }

      consequence = 'The retired URL will redirect to ' +
          matches[0].item_name + '.'
    }

    if (
        loadedProduct.value !== product ||
        replacementId.value.trim().toLowerCase() !== target ||
        (target && !replacementApproved.value) ||
        !retirementReady.value ||
        String(itemId.value) !== String(product.id) ||
        !hasPermission('products.delete')
    ) return

    const message = [
      'Permanently retire ' + product.name + '?',
      consequence,
      'This action cannot be reversed through the editor.',
      'Unsaved product changes will not be saved.'
    ].join('\n\n')

    if (!window.confirm(message)) return

    await api.post('/items/' + product.id + '/retire', {
      confirmed: true,
      replacement_public_id: target || null
    })

    loadedProduct.value = null
    await router.push('/admin/products/items')
  } catch (error) {
    alert(
        error.response?.data?.message ||
        'Could not retire this product.'
    )
  } finally {
    retiring.value = false
  }
}
import RichTextEditor from "@/components/common/RichTextEditor.vue"

const router = useRouter()
const route = useRoute()

watch(() => route.params.id, (next, previous) => {
  if (next === previous) return
  loadedProduct.value = null
  replacementMode.value = ''
  replacementSearch.value = ''
  resetReplacementSearch()
  window.location.reload()
})

/* =========================================================
   MODE
========================================================= */

const isEditMode = computed(() => !!route.params.id)
const itemId = computed(() => route.params.id || null)

/* =========================================================
   STATE
========================================================= */

const loading = ref(false)
const pageLoading = ref(true)
const errorMessage = ref("")

const categories = ref([])
const brands = ref([])
const units = ref([])
const itemTypes = ref([])
const warranties = ref([])

// Quick Create Modals
const showCategoryModal = ref(false)
const showBrandModal = ref(false)
const showUnitModal = ref(false)
const itemTypeSearch = ref("")
const showItemTypeDropdown = ref(false)
const showWarrantyModal = ref(false)

const newWarranty = ref({
    name: '',
    duration_value: 12,
    duration_unit: 'Months',
    description: '',
})

// Quick Create Forms
const newCategory = ref({
  name: '',
  description: '',
  parent_id: null
})

const newBrand = ref({
  name: '',
  description: ''
})

const newUnit = ref({
  name: '',
  description: ''
})



// Open modals
const openCategoryModal = () => {
  showCategoryModal.value = true
}

const openBrandModal = () => {
  showBrandModal.value = true
}

const openUnitModal = () => {
  showUnitModal.value = true
}

const openWarrantyModal = () => {
    showWarrantyModal.value = true
}

const closeWarrantyModal = () => {
    showWarrantyModal.value = false

    newWarranty.value = {
        name: '',
        duration_value: 12,
        duration_unit: 'Months',
        description: '',
    }
}

const submitWarranty = async () => {
    const name = newWarranty.value.name.trim()
    const durationValue = Number(newWarranty.value.duration_value)

    if (!name) {
        alert('Warranty name is required.')
        return
    }

    if (
        newWarranty.value.duration_value === '' ||
        !Number.isInteger(durationValue) ||
        durationValue < 0
    ) {
        alert('Duration must be a whole number of 0 or more.')
        return
    }

    try {
        modalSaving.value = true

        const response = await api.post('/warranties', {
            name,
            duration_value: durationValue,
            duration_unit: newWarranty.value.duration_unit,
            description: newWarranty.value.description.trim() || null,
        })

        const created = response.data.data

        warranties.value.push(created)
        form.value.warranty_id = created.id

        closeWarrantyModal()
    } catch (error) {
        console.error('Create warranty error:', error)
        alert(error.response?.data?.message || 'Failed to create warranty.')
    } finally {
        modalSaving.value = false
    }
}

const modalSaving = ref(false)

const resetCategoryForm = () => {
  newCategory.value = {name: '', code: '', description: '', parent_id: null}
}

const resetBrandForm = () => {
  newBrand.value = {name: '', code: '', description: ''}
}

const resetUnitForm = () => {
  newUnit.value = {name: '', description: ''}
}

const closeCategoryModal = () => {
  showCategoryModal.value = false
  resetCategoryForm()
}

const closeBrandModal = () => {
  showBrandModal.value = false
  resetBrandForm()
}

const closeUnitModal = () => {
  showUnitModal.value = false
  resetUnitForm()
}

const getShippingWeightRange = (weight, unit = "kg") => {
  if (weight === null || weight === undefined || weight === "") return "preserve"

  const weightKg = unit === "g"
    ? Number(weight) / 1000
    : Number(weight)

  if (!Number.isFinite(weightKg) || weightKg <= 0) return "preserve"
  if (weightKg < 1) return "0.5"
  if (weightKg < 2) return "1.5"
  if (weightKg < 3) return "2.5"
  if (weightKg < 4) return "3.5"
  if (weightKg < 5) return "4.5"
  return "custom"
}

/* =========================================================
   FORM
========================================================= */

const form = ref({
  category_id: "",
  brand_id: "",
  unit_id: "",
  item_type_id: "",
  warranty_id: "",

item_code: "",
item_name: "",
  description: "",

  shipping_weight: "",
  shipping_weight_unit: "kg",
  shipping_weight_range: "",
  shipping_weight_range_changed: false,
  shipping_weight_min: "",
  shipping_weight_max: "",

  condition: "new",
  is_serialized: false,
  is_active: true,
  is_new: false,
  new_label_duration: "1_month",
  new_label_expires_at_ms: null,
  reactivate_new_label: false,

  specifications: []
})


/* =========================================================
   SEARCHABLE CATEGORY / BRAND
========================================================= */

const categorySearch = ref("")
const brandSearch = ref("")

const showCategoryDropdown = ref(false)
const showBrandDropdown = ref(false)


/* =========================================================
   FILTER CATEGORIES
========================================================= */

const filteredCategories = computed(() => {
  const term = categorySearch.value.toLowerCase().trim()

  if (!term) {
    return categories.value
  }

  return categories.value.filter(category =>
      String(category.name || "")
          .toLowerCase()
          .includes(term)
  )
})

/* =========================================================
   FILTER BRANDS
========================================================= */

const filteredBrands = computed(() => {
  const term = brandSearch.value.toLowerCase().trim()

  if (!term) {
    return brands.value
  }

  return brands.value.filter(brand =>
      String(brand.name || "")
          .toLowerCase()
          .includes(term)
  )
})

/* =========================================================
   CATEGORY
========================================================= */

const selectCategory = category => {
  form.value.category_id = category.id
  categorySearch.value = category.name
  showCategoryDropdown.value = false
}

const clearCategory = () => {
  form.value.category_id = ""
  categorySearch.value = ""
  showCategoryDropdown.value = false
}

const handleCategoryInput = () => {
  showCategoryDropdown.value = true

  const matchingCategory = categories.value.find(
      category =>
          String(category.name || "").toLowerCase() ===
          categorySearch.value.toLowerCase().trim()
  )

  if (!matchingCategory) {
    form.value.category_id = ""
  }
}

/* =========================================================
   BRAND
========================================================= */

const selectBrand = brand => {
  form.value.brand_id = brand.id
  brandSearch.value = brand.name
  showBrandDropdown.value = false
}

const clearBrand = () => {
  form.value.brand_id = ""
  brandSearch.value = ""
  showBrandDropdown.value = false
}

const handleBrandInput = () => {
  showBrandDropdown.value = true

  const matchingBrand = brands.value.find(
      brand =>
          String(brand.name || "").toLowerCase() ===
          brandSearch.value.toLowerCase().trim()
  )

  if (!matchingBrand) {
    form.value.brand_id = ""
  }
}

// Active warranties only, but keep the item's current one visible when editing
const availableWarranties = computed(() =>
    warranties.value.filter(
        warranty =>
            warranty.is_active ||
            Number(warranty.id) === Number(form.value.warranty_id)
    )
)

const formatWarrantyDuration = (warranty) => {
  const value = Number(warranty.duration_value) || 0

  if (value === 0) return "No warranty"

  const unit = String(warranty.duration_unit || "")

  return `${value} ${value === 1 ? unit.replace(/s$/i, "") : unit}`
}

/* =========================================================
   LOAD DROPDOWN OPTIONS
========================================================= */

const loadOptions = async () => {
  const [
    categoriesResponse,
    brandsResponse,
    unitsResponse,
    itemTypesResponse,
    warrantiesResponse
  ] = await Promise.all([
    api.get("/categories"),
    api.get("/brands"),
    api.get("/units"),
    api.get("/item-types"),
    api.get("/warranties")
  ])

  categories.value = categoriesResponse.data.data || []
  brands.value = brandsResponse.data.data || []
  units.value = unitsResponse.data.data || []
  itemTypes.value = itemTypesResponse.data.data || []
  warranties.value = warrantiesResponse.data.data || []
}


const submitCategory = async () => {
  const name = newCategory.value.name.trim()

  try {
    modalSaving.value = true

    const response = await api.post('/categories', {
      name,
      description: newCategory.value.description.trim() || null,
      parent_id: newCategory.value.parent_id || null
    })

    const created = response.data.data

    categories.value.push(created)
    form.value.category_id = created.id
    categorySearch.value = created.name
    showCategoryDropdown.value = false

    closeCategoryModal()
  } catch (error) {
    console.error('Create category error:', error)
    alert(error.response?.data?.message || 'Failed to create category.')
  } finally {
    modalSaving.value = false
  }
}

const submitBrand = async () => {
  const name = newBrand.value.name.trim()

  if (!name) {
    alert('Brand name is required.')
    return
  }

  try {
    modalSaving.value = true

    const response = await api.post('/brands', {
      name,
      description: newBrand.value.description.trim() || null
    })

    const created = response.data.data

    brands.value.push(created)
    form.value.brand_id = created.id
    brandSearch.value = created.name
    showBrandDropdown.value = false
    newBrand.value.name = ''
    newBrand.value.description = ''

    closeBrandModal()
  } catch (error) {
    console.error('Create brand error:', error)
    alert(error.response?.data?.message || 'Failed to create brand.')
  } finally {
    modalSaving.value = false
  }
}
/* =========================================================
   ITEM TYPE
========================================================= */

const filteredItemTypes = computed(() => {
  const term = itemTypeSearch.value.toLowerCase().trim()

  if (!term) {
    return itemTypes.value
  }

  return itemTypes.value.filter(itemType =>
      String(itemType.name || "")
          .toLowerCase()
          .includes(term)
  )
})

const selectItemType = async (itemType) => {
  form.value.item_type_id = itemType.id
  itemTypeSearch.value = itemType.name
  showItemTypeDropdown.value = false

}

const clearItemType = () => {
  form.value.item_type_id = ""
  itemTypeSearch.value = ""
  showItemTypeDropdown.value = false
  form.value.specifications = []
}

/* =========================================================
   CLOSE DROPDOWNS (outside click / Esc / Tab)
   Closes the list and resets the text to the selected value,
   so typed text that was never selected doesn't linger.
========================================================= */

const closeCategoryDropdown = () => {
  showCategoryDropdown.value = false

  categorySearch.value =
      categories.value.find(
          category =>
              Number(category.id) === Number(form.value.category_id)
      )?.name || ""
}

const closeBrandDropdown = () => {
  showBrandDropdown.value = false

  brandSearch.value =
      brands.value.find(
          brand =>
              Number(brand.id) === Number(form.value.brand_id)
      )?.name || ""
}

const closeItemTypeDropdown = () => {
  showItemTypeDropdown.value = false

  itemTypeSearch.value =
      itemTypes.value.find(
          itemType =>
              Number(itemType.id) === Number(form.value.item_type_id)
      )?.name || ""
}

const submitUnit = async () => {
  const name = newUnit.value.name.trim()

  try {
    modalSaving.value = true

    if (!name) {
      alert('Unit name is required.')
      return
    }

    const response = await api.post('/units', {
      name,
      description: newUnit.value.description.trim() || null
    })

    const created = response.data.data

    units.value.push(created)
    form.value.unit_id = created.id

    closeUnitModal()
  } catch (error) {
    console.error('Create unit error:', error)
    alert(error.response?.data?.message || 'Failed to create unit.')
  } finally {
    modalSaving.value = false
  }
}


/* =========================================================
   PARSE SPECIFICATION OPTIONS
========================================================= */

const parseOptions = raw => {
  if (Array.isArray(raw)) {
    return raw
  }

  if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw)

      if (Array.isArray(parsed)) {
        return parsed
      }
    } catch (error) {
      return raw
          .split(",")
          .map(option => option.trim())
          .filter(Boolean)
    }
  }

  return []
}

/* =========================================================
   LOAD SPECIFICATIONS
========================================================= */

const loadSpecificationsForItemType = async (
    itemTypeId,
    existingValues = []
) => {
  if (!itemTypeId) {
    form.value.specifications = []
    return
  }

  try {
    const response = await api.get(
        `/item-type-specifications/item-type/${itemTypeId}`
    )

    const records = response.data.data || []

    /*
      Convert saved specification values into a map.

      Example:

      {
        1: "16GB",
        2: "512GB",
        3: "Dell"
      }
    */

    const existingValueMap = {}

    existingValues.forEach(record => {
      existingValueMap[Number(record.specification_id)] =
          record.value ?? ""
    })

    form.value.specifications = records.map(record => {
      const specificationId = Number(record.specification_id)

      const spec = record.specification || {}

      return {
        specification_id: specificationId,

        name: spec.name || "",

        code: spec.code || "",

        description: spec.description || "",

        data_type: spec.data_type || "text",

        unit: spec.unit || "",

        options: parseOptions(spec.options),

        is_required: Boolean(record.is_required),

        /*
          IMPORTANT:

          If editing, use existing saved value.
          If creating, this becomes empty.
        */
        value: existingValueMap[specificationId] ?? ""
      }
    })

  } catch (error) {
    console.error(
        "Failed to load item type specifications:",
        error
    )

    form.value.specifications = []

    errorMessage.value =
        error.response?.data?.message ||
        "Failed to load specifications."
  }
}

/* =========================================================
   ITEM TYPE CHANGE
========================================================= */

const handleItemTypeChange = async () => {
  /*
    User manually changed the item type.

    Therefore we load a fresh specification list
    without existing saved values.
  */

  await loadSpecificationsForItemType(
      form.value.item_type_id,
      []
  )
}

/* =========================================================
   LOAD ITEM FOR EDIT
========================================================= */

const loadItem = async () => {
  loadedProduct.value = null
  const requestedId = itemId.value
  if (!itemId.value) {
    return
  }

  const response = await api.get(
      `/items/${itemId.value}`
  )

  const item = response.data.data

  if (String(requestedId) !== String(itemId.value)) {
    throw new Error("Product changed during loading.")
  }

  if (!item) {
    throw new Error("Item not found.")
  }

  /* -----------------------------------------
     Basic fields
  ----------------------------------------- */

  form.value.category_id =
      item.category_id ?? ""

  form.value.brand_id =
      item.brand_id ?? ""

  form.value.unit_id =
      item.unit_id ?? ""

  form.value.item_type_id =
      item.item_type_id ?? ""

  form.value.warranty_id =
      item.warranty_id ?? ""

  form.value.item_code =
      item.item_code ?? ""


  form.value.item_name =
      item.item_name ?? ""

  form.value.description =
      item.description ?? ""

  form.value.shipping_weight =
      item.shipping_weight ?? ""

  form.value.shipping_weight_unit =
      item.shipping_weight_unit ?? "kg"

  form.value.shipping_weight_range =
      getShippingWeightRange(
          item.shipping_weight,
          item.shipping_weight_unit ?? "kg"
      )

  const existingWeightKg =
      item.shipping_weight_unit === "g"
          ? Number(item.shipping_weight) / 1000
          : Number(item.shipping_weight)

  if (
      Number.isFinite(existingWeightKg) &&
      existingWeightKg >= 5
  ) {
      form.value.shipping_weight_min = Math.floor(existingWeightKg)
      form.value.shipping_weight_max = Math.floor(existingWeightKg) + 1
  } else {
      form.value.shipping_weight_min = ""
      form.value.shipping_weight_max = ""
  }

  // Preserve the original exact weight unless the admin changes the range.
  form.value.shipping_weight_range_changed = false

  form.value.condition =
      item.condition ?? "new"

  form.value.is_serialized =
      Boolean(item.is_serialized)

  form.value.is_active =
      Boolean(item.is_active)

  form.value.is_new =
      Boolean(item.is_new)

  form.value.new_label_duration =
      item.new_label_duration || "1_month"

  form.value.new_label_expires_at_ms =
      item.new_label_expires_at_ms ?? null

  form.value.reactivate_new_label = false

  /* -----------------------------------------
     Category display value
  ----------------------------------------- */

  categorySearch.value =
      item.category?.name ||
      categories.value.find(
          category =>
              Number(category.id) ===
              Number(item.category_id)
      )?.name ||
      ""

  /* -----------------------------------------
     Brand display value
  ----------------------------------------- */

  brandSearch.value =
      item.brand?.name ||
      brands.value.find(
          brand =>
              Number(brand.id) ===
              Number(item.brand_id)
      )?.name ||
      ""


  itemTypeSearch.value =
      item.itemType?.name ||
      itemTypes.value.find(
          itemType =>
              Number(itemType.id) === Number(item.item_type_id)
      )?.name ||
      ""


  /* -----------------------------------------
     Specifications
  ----------------------------------------- */

  if (item.item_type_id) {
} else {

    form.value.specifications = []

  }

  if (
      String(item.id) !== String(requestedId) ||
      typeof item.public_id !== 'string' ||
      !publicIdPattern.test(item.public_id) ||
      typeof item.permanently_retired !== 'boolean'
  ) {
    throw new Error("Could not verify product lifecycle state.")
  }

  loadedProduct.value = {
    id: item.id,
    publicId: item.public_id,
    name: item.item_name,
    retired: item.permanently_retired
  }

}

/* =========================================================
   SUBMIT FORM
========================================================= */

const submitForm = async () => {
  if (retiring.value || loading.value || pageLoading.value) return

  if (isEditMode.value && loadedProduct.value?.retired) {
    alert("Permanently retired products cannot be edited.")
    return
  }

  if (
      isEditMode.value &&
      (
          !loadedProduct.value ||
          String(loadedProduct.value.id) !== String(itemId.value)
      )
  ) {
    alert("Reload the product before saving.")
    return
  }

  if (
      loadedProduct.value?.retired &&
      (
          form.value.is_active ||
          form.value.item_name !== loadedProduct.value.name
      )
  ) {
    alert("Retired products cannot be renamed or reactivated.")
    return
  }

  errorMessage.value = ""

  if (
    !isEditMode.value &&
    (
      !form.value.shipping_weight_range ||
      form.value.shipping_weight_range === "preserve"
    )
  ) {
    errorMessage.value = "Please select a shipping weight range."
    alert(errorMessage.value)
    return
  }

  if (
    isEditMode.value &&
    form.value.shipping_weight_range === "preserve" &&
    form.value.shipping_weight_range_changed
  ) {
    errorMessage.value = "Please select a valid shipping weight range."
    alert(errorMessage.value)
    return
  }

  if (form.value.shipping_weight_range === "custom") {
    const min = Number(form.value.shipping_weight_min)
    const max = Number(form.value.shipping_weight_max)

    if (
      form.value.shipping_weight_min === "" ||
      form.value.shipping_weight_max === "" ||
      !Number.isFinite(min) ||
      !Number.isFinite(max) ||
      min < 0 ||
      max <= min
    ) {
      errorMessage.value = "Enter a valid custom weight range. The maximum must be greater than the minimum."
      alert(errorMessage.value)
      return
    }
  }

  try {

    loading.value = true

    /* -----------------------------------------
       Item payload
    ----------------------------------------- */

    const payload = {

      category_id:
          form.value.category_id || null,

      brand_id:
          form.value.brand_id || null,

      unit_id:
          form.value.unit_id || null,

      item_type_id:
          form.value.item_type_id || null,

      warranty_id:
          form.value.warranty_id || null,

qb_item_code: null,

      item_name:
          form.value.item_name.trim(),

      description:
          (form.value.description || "").trim() || null,

      shipping_weight:
          form.value.shipping_weight_range_changed
              ? (
                  form.value.shipping_weight_range === "custom"
                      ? Number((
                          Number(form.value.shipping_weight_min) +
                          Number(form.value.shipping_weight_max)
                      ) / 2)
                      : Number(form.value.shipping_weight_range)
                )
              : (form.value.shipping_weight !== ""
                  ? Number(form.value.shipping_weight)
                  : null),

      shipping_weight_unit:
          form.value.shipping_weight_range_changed
              ? "kg"
              : form.value.shipping_weight_unit,

      condition:
      form.value.condition,

      is_serialized:
      form.value.is_serialized,

      is_active:
      form.value.is_active,

      is_new:
      Boolean(form.value.is_new),

      new_label_duration:
      form.value.is_new
        ? form.value.new_label_duration
        : undefined,

      reactivate_new_label:
      Boolean(form.value.is_new && form.value.reactivate_new_label)
    }

    let savedItemId

    /* =====================================================
       CREATE
    ===================================================== */

    if (!isEditMode.value) {

      const response = await api.post(
          "/items",
          payload
      )

      const createdItem =
          response.data.data

      savedItemId =
          createdItem.id

    }

    /* =====================================================
       EDIT
    ===================================================== */

    else {

      savedItemId = itemId.value

      await api.put(
          `/items/${savedItemId}`,
          payload
      )

    }

    /* =====================================================
       SUCCESS
    ===================================================== */

    alert(
        isEditMode.value
            ? "Item updated successfully."
            : "Item created successfully."
    )

    router.push("/admin/products/items")

  } catch (error) {

    console.error(
        isEditMode.value
            ? "Failed to update item:"
            : "Failed to create item:",
        error
    )

    errorMessage.value =
        error.response?.data?.message ||
        (
            isEditMode.value
                ? "Failed to update item."
                : "Failed to create item."
        )

    alert(errorMessage.value)

  } finally {

    loading.value = false

  }
}

/* =========================================================
   BACK
========================================================= */

const goBack = () => {
  if (retiring.value || loading.value) return
  router.push("/admin/products/items")
}

/* =========================================================
   INITIAL LOAD
========================================================= */

onMounted(async () => {

  try {

    pageLoading.value = true

    errorMessage.value = ""

    /*
      1. Load dropdown options first
      2. If edit mode, load existing item
      3. Existing category/brand names can then be resolved
    */

    await loadOptions()

    if (isEditMode.value) {

      await loadItem()
    }

  } catch (error) {

    console.error(
        "Initial item form loading error:",
        error
    )

    errorMessage.value =
        error.response?.data?.message ||
        error.message ||
        "Failed to load item."

  } finally {

    pageLoading.value = false

  }

})
</script>

<style scoped>
.item-form-page {
  width: 100%;
  max-width: 1100px;
  margin: 0 auto;
  font-family: var(--font-family);
}

.form-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--spacing-lg);
  margin-bottom: var(--spacing-2xl);
}

.form-header h1 {
  font-size: var(--font-size-2xl);
  font-weight: var(--font-weight-bold);
  color: var(--color-text-primary);
}

.form-header p {
  margin-top: 5px;
  font-size: var(--font-size-md);
  color: var(--color-text-secondary);
}

.form-section {
  margin-bottom: var(--spacing-xl);
  padding: var(--spacing-2xl);
  background: var(--color-surface);
  border: 1px solid var(--color-border-light);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-sm);
}

.section-header {
  margin-bottom: var(--spacing-xl);
}

.section-header h2 {
  font-size: var(--font-size-xl);
  font-weight: var(--font-weight-bold);
  color: var(--color-text-primary);
}

.section-header p {
  margin-top: 5px;
  font-size: var(--font-size-md);
  color: var(--color-text-secondary);
}

.form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--spacing-xl);
}

.form-group {
  display: flex;
  flex-direction: column;
}

.form-group label {
  margin-bottom: var(--spacing-sm);
  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-semibold);
  color: var(--color-text-primary);
}

.form-group label span {
  color: var(--color-danger);
}

input,
select,
textarea {
  width: 100%;
  box-sizing: border-box;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  background: var(--color-surface);
  color: var(--color-text-primary);
  font-family: inherit;
  font-size: var(--font-size-md);
  outline: none;
  transition: border-color var(--transition-fast),
  box-shadow var(--transition-fast);
}

input,
select {
  height: 40px;
  padding: 0 var(--spacing-lg);
}

textarea {
  padding: 10px var(--spacing-lg);
  resize: vertical;
}

input::placeholder,
textarea::placeholder {
  color: var(--color-text-muted);
}

input:focus,
select:focus,
textarea:focus {
  border-color: var(--color-primary);
  box-shadow: 0 0 0 3px var(--color-primary-light);
}

/* =========================
   Searchable select
   ========================= */

.searchable-select-group {
  position: relative;
}

.searchable-select {
  position: relative;
  width: 100%;
}

.searchable-select input {
  width: 100%;
  padding: 10px 40px 10px 12px;
  border: 1px solid #d1d5db;
  border-radius: 6px;
  background: #fff;
  font-size: 14px;
  outline: none;
  box-sizing: border-box;
}

.searchable-select input:focus {
  border-color: #2563eb;
}

.searchable-dropdown {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  right: 0;
  max-height: 220px;
  overflow-y: auto;
  background: #fff;
  border: 1px solid #d1d5db;
  border-radius: 6px;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.12);
  z-index: 1000;
}

.dropdown-option {
  padding: 10px 12px;
  cursor: pointer;
  font-size: 14px;
}

.dropdown-option:hover {
  background: #f3f4f6;
}

.dropdown-empty {
  padding: 12px;
  color: #6b7280;
  font-size: 14px;
}

.clear-search {
  position: absolute;
  right: 10px;
  top: 50%;
  transform: translateY(-50%);
  border: none;
  background: transparent;
  font-size: 20px;
  color: #6b7280;
  cursor: pointer;
  padding: 0;
}

.clear-search:hover {
  color: #111827;
}

/* =========================
   Checkbox group
   ========================= */

.checkbox-group {
  justify-content: center;
}

.checkbox-group label {
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: var(--spacing-sm);
  margin-bottom: var(--spacing-xs);
  font-size: var(--font-size-md);
  cursor: pointer;
}

.checkbox-group input {
  width: 16px;
  height: 16px;
  padding: 0;
  accent-color: var(--color-primary);
}

.checkbox-group small {
  margin-left: 24px;
  font-size: var(--font-size-xs);
  color: var(--color-text-muted);
}

/* =========================
   Buttons
   ========================= */

.form-actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--spacing-md);
  margin-top: var(--spacing-2xl);
}

.btn-primary,
.btn-secondary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 40px;
  padding: 0 var(--spacing-xl);
  border-radius: var(--radius-lg);
  font-family: inherit;
  font-size: var(--font-size-md);
  font-weight: var(--font-weight-semibold);
  white-space: nowrap;
  cursor: pointer;
  transition: background var(--transition-fast),
  color var(--transition-fast),
  border-color var(--transition-fast);
}

.btn-primary {
  border: none;
  background: var(--color-primary);
  color: var(--color-text-light);
}

.btn-primary:hover:not(:disabled) {
  background: var(--color-primary-hover);
}

.btn-primary:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.btn-secondary {
  border: 1px solid var(--color-border-light);
  background: var(--color-surface);
  color: var(--color-text-secondary);
}

.btn-secondary:hover {
  background: var(--color-hover-bg);
  color: var(--color-text-primary);
}

/* =========================
   Specifications
   ========================= */

.specification-row {
  display: grid;
  grid-template-columns: 1fr 1fr auto;
  gap: var(--spacing-lg);
  align-items: end;
  margin-bottom: var(--spacing-lg);
  padding: var(--spacing-lg);
  background: var(--color-submenu-bg);
  border: 1px solid var(--color-border-light);
  border-radius: var(--radius-lg);
}

.specification-action {
  display: flex;
  align-items: flex-end;
}

.btn-remove {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 40px;
  padding: 0 var(--spacing-lg);
  border: 1px solid var(--color-danger-light);
  border-radius: var(--radius-lg);
  background: var(--color-danger-bg);
  color: var(--color-danger);
  font-family: inherit;
  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-semibold);
  white-space: nowrap;
  cursor: pointer;
  transition: background var(--transition-fast),
  color var(--transition-fast),
  border-color var(--transition-fast);
}

.btn-remove:hover {
  background: var(--color-danger);
  border-color: var(--color-danger);
  color: var(--color-text-light);
}

/* ========================================
   Quick Create
======================================== */

.select-with-action {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.quick-create-button {
  align-self: flex-start;
  margin-top: 8px;
  padding: 0;
  border: none;
  background: transparent;
  color: #2563eb;
  font-size: 14px;
  font-weight: 500;
  cursor: pointer;
}

.quick-create-button:hover {
  text-decoration: underline;
}

/* ========================================
   Modal
======================================== */

.modal-overlay {
  position: fixed;
  inset: 0;
  z-index: 1000;

  display: flex;
  align-items: center;
  justify-content: center;

  padding: 24px;

  background: rgba(15, 23, 42, 0.55);
}

.modal-container {
  width: 100%;
  max-width: 600px;
  max-height: 90vh;

  display: flex;
  flex-direction: column;

  background: #ffffff;
  border-radius: 12px;

  box-shadow: 0 20px 50px rgba(0, 0, 0, 0.2);

  overflow: hidden;
}

.modal-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;

  padding: 24px;

  border-bottom: 1px solid #e5e7eb;
}

.modal-header h2 {
  margin: 0 0 6px;
  font-size: 20px;
  font-weight: 600;
  color: #111827;
}

.modal-header p {
  margin: 0;
  font-size: 14px;
  color: #6b7280;
}

.modal-close {
  width: 32px;
  height: 32px;

  display: flex;
  align-items: center;
  justify-content: center;

  border: none;
  background: transparent;

  font-size: 24px;
  line-height: 1;

  color: #6b7280;

  cursor: pointer;
  border-radius: 6px;
}

.modal-close:hover {
  background: #f3f4f6;
  color: #111827;
}

.modal-body {
  padding: 24px;
  overflow-y: auto;
}

.modal-hint {
  margin: 16px 0 0;
  padding: 12px;
  border-radius: 7px;
  background: #f9fafb;
  color: #6b7280;
  font-size: 13px;
  line-height: 1.5;
}

.modal-footer {
  display: flex;
  justify-content: flex-end;
  gap: 12px;

  padding: 16px 24px;

  border-top: 1px solid #e5e7eb;
  background: #f9fafb;
}

/* ========================================
   Modal Form
======================================== */

.modal-body .form-group {
  margin-bottom: 20px;
}

.modal-body .form-group:last-child {
  margin-bottom: 0;
}

.modal-body label {
  display: block;

  margin-bottom: 7px;

  font-size: 14px;
  font-weight: 500;

  color: #374151;
}

.modal-body label span {
  color: #dc2626;
}

.modal-body input,
.modal-body select,
.modal-body textarea {
  width: 100%;

  box-sizing: border-box;

  padding: 10px 12px;

  border: 1px solid #d1d5db;
  border-radius: 7px;

  background: #ffffff;

  font-size: 14px;
  color: #111827;

  outline: none;
}

.modal-body input:focus,
.modal-body select:focus,
.modal-body textarea:focus {
  border-color: #2563eb;

  box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.1);
}

.modal-body textarea {
  resize: vertical;
  min-height: 90px;
}

.warranty-select-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.warranty-select-row select {
  flex: 1;
  min-width: 0;
}

@media (max-width: 600px) {
  .warranty-select-row {
    align-items: stretch;
    flex-direction: column;
  }
}

/* ========================================
   Responsive
======================================== */

@media (max-width: 640px) {
  .modal-overlay {
    padding: 12px;
  }

  .modal-container {
    max-height: 95vh;
  }

  .modal-header,
  .modal-body,
  .modal-footer {
    padding: 18px;
  }

  .modal-footer {
    flex-direction: column-reverse;
  }

  .modal-footer button {
    width: 100%;
  }

  .color-entry {
    grid-template-columns: auto 1fr;
  }

  .color-entry input[type="text"],
  .color-entry .btn-primary {
    grid-column: 1 / -1;
  }

  .section-header-row {
    flex-direction: column;
  }
}

@media (max-width: 768px) {
  .form-header {
    flex-direction: column;
    align-items: flex-start;
  }

  .form-grid {
    grid-template-columns: 1fr;
  }

  .form-actions {
    flex-direction: column-reverse;
  }

  .specification-row {
    grid-template-columns: 1fr;
    gap: var(--spacing-md);
  }

  .btn-remove {
    width: 100%;
  }

  .btn-primary,
  .btn-secondary {
    width: 100%;
  }
}

/* Permanent retirement panel, scoped to this editor section only. */
.retirement-section { padding: 0; border-color: #fecaca; }
.retirement-details > summary { display: flex; align-items: center; gap: 12px; padding: 16px 20px; cursor: pointer; list-style: none; }
.retirement-details > summary::-webkit-details-marker { display: none; }
.retirement-details > summary:focus-visible { outline: 2px solid #b91c1c; outline-offset: 3px; border-radius: 8px; }
.retirement-icon { display: grid; place-items: center; flex: 0 0 32px; height: 32px; border-radius: 50%; background: #fef2f2; color: #b91c1c; font-weight: 800; }
.retirement-summary-text { display: grid; gap: 4px; flex: 1; min-width: 0; }
.retirement-summary-text strong { color: #b91c1c; font-size: 15px; }
.retirement-summary-text small, .retirement-choice small, .retirement-search-message, .retirement-footer p { color: var(--color-text-secondary, #64748b); font-size: 13px; line-height: 1.5; }
.retirement-chevron { color: #b91c1c; font-size: 20px; }
.retirement-details[open] .retirement-chevron { transform: rotate(180deg); }
.retirement-body { border-top: 1px solid #fee2e2; padding: 20px; display: grid; gap: 18px; }
.retirement-warning { background: #fff7ed; color: #9a3412; border: 1px solid #fed7aa; border-radius: 8px; padding: 12px 14px; font-size: 13px; line-height: 1.55; }
.retirement-warning p { margin: 5px 0 0; }
.retirement-product { display: grid; gap: 4px; padding: 12px 14px; background: var(--color-surface, #fff); border: 1px solid var(--color-border-light, #e5e7eb); border-radius: 8px; overflow-wrap: anywhere; }
.retirement-product span { color: var(--color-text-secondary, #64748b); font-size: 12px; }
.retirement-product strong { font-size: 14px; }
.retirement-options { min-width: 0; border: 0; margin: 0; padding: 0; display: grid; gap: 9px; }
.retirement-options legend { font-size: 14px; font-weight: 650; margin-bottom: 10px; padding: 0; }
.retirement-choice { display: flex; align-items: flex-start; gap: 10px; padding: 11px 12px; border: 1px solid var(--color-border-light, #e5e7eb); border-radius: 8px; cursor: pointer; }
.retirement-choice > input[type="checkbox"], .retirement-choice > input[type="radio"] { appearance: auto; flex: 0 0 16px; width: 16px; height: 16px; min-width: 16px; max-width: 16px; padding: 0; margin: 3px 0 0; accent-color: #b91c1c; cursor: pointer; }
.retirement-choice > span { display: grid; gap: 3px; min-width: 0; font-size: 13px; line-height: 1.45; }
.retirement-choice:focus-within { border-color: #b91c1c; }
.retirement-choice:has(input:checked) { border-color: #fca5a5; background: #fef2f2; color: #7f1d1d; }
.retirement-search { display: grid; gap: 8px; padding: 10px 0; }
.retirement-search label { font-size: 13px; font-weight: 600; }
.retirement-search-row { display: flex; align-items: center; gap: 8px; }
.retirement-search-row input { flex: 1; min-width: 0; }
.retirement-search-button { flex: 0 0 auto; height: 40px; padding: 0 16px; background: var(--color-surface, #fff); color: var(--color-text-primary, #111827); border: 1px solid var(--color-border, #d1d5db); border-radius: 8px; font: inherit; cursor: pointer; }
.retirement-result { display: grid; gap: 6px; min-width: 0; }
.retirement-result select { max-width: 100%; }
.retirement-search-message { margin: 0; }
.retirement-confirmation { margin-top: 3px; }
.retirement-footer { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 14px; border-top: 1px solid #fee2e2; padding-top: 16px; }
.retirement-footer p { margin: 0; flex: 1 1 240px; }
.retirement-danger-button { border: 1px solid #b91c1c; background: #b91c1c; color: white; border-radius: 8px; padding: 11px 16px; font: inherit; font-size: 13px; font-weight: 650; cursor: pointer; }
.retirement-danger-button:hover:not(:disabled) { background: #991b1b; }
.retirement-danger-button:disabled, .retirement-search-button:disabled { opacity: .48; cursor: not-allowed; }
.retirement-danger-button:focus-visible, .retirement-search-button:focus-visible { outline: 2px solid #b91c1c; outline-offset: 3px; }
@media (max-width: 600px) {
  .retirement-details > summary, .retirement-body { padding: 14px; }
  .retirement-danger-button { width: 100%; }
  .retirement-search-row { flex-wrap: wrap; }
  .retirement-search-row input { flex-basis: 100%; }
  .retirement-search-button { width: 100%; }
}

</style>
