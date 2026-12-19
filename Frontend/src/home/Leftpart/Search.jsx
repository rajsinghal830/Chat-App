import { FaSearch } from "react-icons/fa";

function Search({ value, onChange }) {
  return (
    <div className="px-4 py-3">
      <label className="flex items-center gap-2 rounded-lg border border-gray-700 bg-slate-900 p-3 focus-within:border-blue-500">
        <FaSearch className="shrink-0 text-gray-400" aria-hidden="true" />
        <input
          type="search"
          aria-label="Search users"
          className="grow bg-transparent outline-none placeholder:text-gray-500"
          placeholder="Search users"
          autoComplete="off"
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      </label>
    </div>
  );
}

export default Search;
